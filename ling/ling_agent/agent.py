"""Public coding-agent integration facade."""

from __future__ import annotations

import asyncio
import inspect
import json
import time
import uuid
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Sequence

from ling_ai.stream import StreamFunction, StreamOptions
from ling_ai.types import (
    AssistantMessage,
    Context,
    ImageContent,
    Message,
    Model,
    TextContent,
    ToolCall,
    Usage,
    UserMessage,
)
from ling_core import (
    Agent,
    AgentInputBlocked,
    AgentLoopLimitError,
    HookRegistry,
    PostToolUse,
    PreToolUse,
    Stop,
)

from .approvals import (
    ApprovalDecision,
    ApprovalHandler,
    ApprovalRequest,
    create_approval_hook,
)
from .browser_bridge import BrowserBridge
from .attachments import (
    IMAGE_UNSUPPORTED_MESSAGE,
    MAX_ATTACHMENT_FILE_BYTES,
    MAX_USER_ATTACHMENTS,
    UserAttachment,
    friendly_provider_error,
)
from .compaction import (
    CompactionOutcome,
    CompactionRecord,
    CompactionRow,
    SummarizeFn,
    attempt_compaction,
    build_summarizer_messages,
    project_model_messages,
    rows_from_messages,
    summary_instructions,
    wrap_summary,
)
from .context_usage import (
    ContextBreakdown,
    ContextUsage,
    build_context_breakdown,
    build_context_usage,
)
from .background_tasks import (
    BackgroundTaskManager,
    background_notification_message,
)
from .command_calls import CommandCallRegistry
from .commands import expand_custom_command, load_commands
from .computer.service import ComputerService
from .config import HarnessConfig
from .effects import ApprovalMode
from .events import (
    AssistantMessageCommitted,
    BackgroundTaskNotice,
    BackgroundTasksCompleted,
    EventSink,
    ToolOutputDelta,
    ToolResultCommitted,
    UserMessageCommitted,
)
from .file_state import FileReadTracker, create_read_guard_hook
from .hooks import ConfiguredHooks
from .local_settings import LocalSettingsStore
from .memory import MemoryStore
from .mcp import McpManager, create_mcp_tools
from .mentions import format_referenced_files, resolve_file_mentions
from .orca import (
    OrcaVisualsContext,
    orca_skills_root,
    orca_visuals_context,
)
from .plans import PlanStore
from .prompt import build_system_prompt, current_surface
from .questions import QuestionHandler
from .selections import (
    MAX_USER_SELECTIONS,
    UserSelection,
)
from .session import Session, SessionApprovalHandler
from .skills import (
    Skill,
    expand_skill_command,
    load_skills,
    skill_available_on_surface,
)
from .subagents import SubagentRunner, TraceSink
from .storage import (
    BackgroundTaskRecord,
    SQLiteSessionStore,
    default_database_path,
)
from .streaming import StreamFrameBuffer
from .timeline import TimelineProjector, TimelineSnapshot
from .web import WebClient
from .tools import (
    create_browser_tools,
    create_command_tools,
    create_computer_tools,
    create_document_tools,
    create_file_tools,
    create_mutation_tools,
    create_plan_tools,
    create_question_tools,
    create_search_tools,
    create_skill_tools,
    create_subagent_tools,
    create_memory_tools,
    create_web_tools,
)
from .tools.spill import create_spill_hook
from .workspace import Workspace

if TYPE_CHECKING:
    from ling_retrieval.embedding import Embedder


def _now_ms() -> int:
    return int(time.time() * 1000)


def _selection_context(selections: Sequence[UserSelection]) -> str:
    blocks: list[str] = []
    for selection in selections:
        lines = (
            f"{selection.line_count} line"
            if selection.line_count == 1
            else f"{selection.line_count} lines"
        )
        if selection.kind == "editor":
            location = selection.label
            if selection.start_line is not None:
                end_line = selection.end_line or selection.start_line
                location += f" (lines {selection.start_line}-{end_line}, {lines})"
            else:
                location += f" ({lines})"
        elif selection.kind == "terminal":
            location = f"Terminal: {selection.label} ({lines})"
        else:
            location = f"Chat: {selection.label} ({lines})"
        blocks.append(f"--- {location} ---\n{selection.text}")
    return "Selected context (quoted by the user):\n\n" + "\n\n".join(blocks)


class _DenyAllApprovalHandler:
    async def request(self, request: ApprovalRequest) -> ApprovalDecision:
        return ApprovalDecision.DENY


class CodingAgent:
    """Assemble the full coding-agent harness over one workspace."""

    def __init__(
        self,
        *,
        model: Model,
        stream_fn: StreamFunction,
        workspace_root: str | Path,
        storage_root: str | Path | None = None,
        config: HarnessConfig | None = None,
        approvals: ApprovalHandler | None = None,
        event_sink: EventSink | None = None,
        summarize_fn: SummarizeFn | None = None,
        builtin_skills_root: str | Path | None = None,
        global_skills_root: str | Path | None = None,
        questions: QuestionHandler | None = None,
        embedder: "Embedder | None" = None,
        subagent_trace_sink: TraceSink | None = None,
        browser_bridge: BrowserBridge | None = None,
        computer_service: ComputerService | None = None,
        web_client: WebClient | None = None,
        global_memory_root: str | Path | None = None,
        background_tasks: BackgroundTaskManager | None = None,
        session_id: str | None = None,
        compaction_sink: Callable[[dict[str, Any]], Any] | None = None,
    ) -> None:
        self.model = model
        self.stream_fn = stream_fn
        self.config = config or HarnessConfig()
        surface = current_surface()
        self._orca_visuals = (
            orca_visuals_context(create_scratch=True)
            if surface == "orca"
            else OrcaVisualsContext()
        )
        orca_scratch = self._orca_visuals.scratch_dir
        self.workspace = Workspace(
            workspace_root,
            self.config,
            extra_write_roots=(orca_scratch,) if orca_scratch else (),
        )
        self.file_reads = FileReadTracker()
        self.local_settings = LocalSettingsStore(self.workspace.root)
        self.hook_manager = ConfiguredHooks(
            self.workspace.root,
            local_settings=self.local_settings,
        )
        self.background_tasks = background_tasks
        self._command_calls = CommandCallRegistry(
            background_tasks,
            self.workspace.root,
        )
        self.plans = PlanStore(self.workspace.root)
        self.approvals = approvals or _DenyAllApprovalHandler()
        self.event_sink = event_sink
        self.summarize_fn = summarize_fn
        self.compaction_sink = compaction_sink
        self.questions = questions
        self.embedder = embedder
        self.browser_bridge = browser_bridge
        self.computer_service = computer_service
        self.web_client = web_client
        self.global_memory_root = (
            Path(global_memory_root).expanduser().resolve()
            if global_memory_root is not None
            else None
        )
        self.memory_store = MemoryStore(
            self.workspace.root,
            global_root=self.global_memory_root,
        )
        self.mcp_manager = McpManager(self.workspace.root)
        self.subagents = SubagentRunner(
            model=model,
            stream_fn=stream_fn,
            workspace=self.workspace,
            config=self.config,
            embedder=embedder,
            trace_sink=subagent_trace_sink,
        )
        self._builtin_skills_root = (
            Path(builtin_skills_root).expanduser().resolve()
            if builtin_skills_root is not None
            else None
        )
        self._global_skills_root = (
            Path(global_skills_root).expanduser().resolve()
            if global_skills_root is not None
            else None
        )
        self._orca_skills_root = (
            orca_skills_root() if surface == "orca" else None
        )
        skill_result = load_skills(
            self._builtin_skills_root,
            self.workspace.root,
            orca_root=self._orca_skills_root,
            global_root=self._global_skills_root,
        )
        self.skills: tuple[Skill, ...] = skill_result.skills
        self.skill_diagnostics = skill_result.diagnostics
        self._skill_read_roots = tuple(
            root for root in skill_result.roots if root.is_dir()
        )
        orca_scratch = self.workspace.extra_write_roots
        self._extra_read_roots = (
            *self._skill_read_roots,
            *orca_scratch,
        )
        resolved_storage_root = (
            storage_root
            if storage_root is not None
            else self.config.storage_root
        )
        self.store = SQLiteSessionStore(
            default_database_path(resolved_storage_root)
        )
        self._session: Session | None = None
        self._initial_session_id = session_id
        self._init_lock = asyncio.Lock()
        self._prompt_lock = asyncio.Lock()
        self._cancel_event: asyncio.Event | None = None
        self._closed = False
        self._prompt_component_chars: dict[str, int] = {}
        self._prompt_report: dict[str, Any] = {}
        self._tool_component_chars: dict[str, int] = {}

    @property
    def session(self) -> Session | None:
        return self._session

    async def _ensure_session(self) -> Session:
        if self._closed:
            raise RuntimeError("CodingAgent is closed")
        if self._session is not None:
            return self._session

        async with self._init_lock:
            if self._session is not None:
                return self._session
            await self.store.recover_interrupted_approvals()
            tools = await self._create_tools_async()
            prompt = build_system_prompt(
                self.workspace,
                config=self.config,
                tool_names=[tool.definition.name for tool in tools],
                skills=self.skills,
                global_memory_root=self.global_memory_root,
            )
            self._record_context_components(prompt, tools)
            context = Context(system_prompt=prompt.system_prompt)
            self._session = await Session.create(
                self.store,
                workspace_root=self.workspace.root,
                session_id=self._initial_session_id,
                context=context,
                sink=self.event_sink,
                frames=StreamFrameBuffer(),
            )
            self._initial_session_id = None
            await self.hook_manager.session_start(
                session_id=self._session.session_id,
                surface=current_surface(),
            )
            return self._session

    async def ensure_session(self) -> Session:
        return await self._ensure_session()

    async def resume(self, session_id: str) -> Session:
        if self._closed:
            raise RuntimeError("CodingAgent is closed")
        if self._session is not None:
            if self._session.session_id == session_id:
                return self._session
            raise RuntimeError("CodingAgent already owns another session")

        async with self._init_lock:
            if self._session is not None:
                if self._session.session_id == session_id:
                    return self._session
                raise RuntimeError("CodingAgent already owns another session")

            await self.store.recover_interrupted_approvals()
            record = await self.store.get_session(session_id)
            if record is None:
                raise ValueError(f"Unknown session: {session_id}")

            tools = await self._create_tools_async(plan_mode=record.plan_mode)
            prompt = build_system_prompt(
                self.workspace,
                config=self.config,
                tool_names=[tool.definition.name for tool in tools],
                skills=self.skills,
                global_memory_root=self.global_memory_root,
                plan_mode=record.plan_mode,
            )
            self._record_context_components(prompt, tools)
            context = Context(system_prompt=prompt.system_prompt)
            events = await self.store.load_committed(session_id)
            context.messages.extend(
                messages_from_committed_events(
                    events,
                    workspace=self.workspace,
                )
            )
            seed_history = getattr(self.event_sink, "seed_committed", None)
            if callable(seed_history):
                seed_history(events)
            self._session = await Session.load(
                self.store,
                session_id,
                context=context,
                sink=self.event_sink,
                frames=StreamFrameBuffer(),
            )
            await self.hook_manager.session_start(
                session_id=self._session.session_id,
                surface=current_surface(),
            )
            return self._session

    def _skills_for_surface(self) -> tuple[Skill, ...]:
        surface = current_surface()
        return tuple(
            skill
            for skill in self.skills
            if skill_available_on_surface(skill.name, surface)
        )

    async def _publish_tool_output(
        self,
        call_id: str,
        stream: str,
        text: str,
    ) -> None:
        if self._closed or not text:
            return
        session = self._session
        if session is None:
            return
        frame = (
            ToolOutputDelta(stdout=text)
            if stream == "stdout"
            else ToolOutputDelta(stderr=text)
        )
        try:
            await session.publish_frame(frame, call_id=call_id)
        except Exception:
            pass

    def _create_tools(self, plan_mode: bool = False):
        surface = current_surface()
        tools = [
            *create_file_tools(
                self.workspace,
                extra_read_roots=self._extra_read_roots,
                file_reads=self.file_reads,
            ),
            *create_search_tools(
                self.workspace,
                embedder=self.embedder,
            ),
            *create_mutation_tools(
                self.workspace,
                file_reads=self.file_reads,
            ),
            *create_command_tools(
                self.workspace,
                self.config,
                command_calls=self._command_calls,
                output_sink=self._publish_tool_output,
            ),
            *create_document_tools(self.workspace, self.config),
            *create_question_tools(self.questions),
            *create_skill_tools(
                self._skills_for_surface(),
                max_body_chars=self.config.max_tool_result_chars,
            ),
            *create_plan_tools(self.plans),
            *create_subagent_tools(
                self.subagents,
                submit_background=(
                    self._submit_background_task
                    if self.background_tasks is not None
                    else None
                ),
            ),
            *create_memory_tools(self.memory_store),
        ]
        if self.browser_bridge is not None and surface != "orca":
            tools.extend(
                create_browser_tools(
                    self.browser_bridge,
                    self.config,
                )
            )
        if (
            self.computer_service is not None
            and self.config.computer_use.enabled
            and surface != "orca"
        ):
            tools.extend(
                create_computer_tools(
                    self.computer_service,
                    self.config,
                )
            )
        if self.web_client is not None:
            tools.extend(
                create_web_tools(
                    self.web_client,
                    self.config,
                )
            )
        if plan_mode:
            return [
                tool
                for tool in tools
                if tool.definition.name not in {"write_file", "edit_file"}
            ]
        return [
            tool
            for tool in tools
            if tool.definition.name not in {"create_plan", "update_plan"}
        ]

    async def _create_tools_async(self, plan_mode: bool = False):
        tools = self._create_tools(plan_mode=plan_mode)
        tools.extend(
            await create_mcp_tools(
                self.mcp_manager,
                {tool.definition.name for tool in tools},
            )
        )
        return tools

    def _create_hooks(self, session: Session) -> HookRegistry:
        hooks = HookRegistry()
        hooks.register(
            PostToolUse,
            create_spill_hook(
                self.workspace,
                session_id=session.session_id,
                config=self.config,
                exempt_tools=frozenset({"load_skill"}),
            ),
        )
        session.register_hooks(hooks)
        if self.computer_service is not None:
            self.computer_service.bind_session(session.session_id)
        hooks.register(
            PreToolUse,
            create_read_guard_hook(self.workspace, self.file_reads),
        )

        async def configured_pre_tool(event: PreToolUse):
            return await self.hook_manager.pre_tool_use(
                session_id=session.session_id,
                call=event.call,
                cancel_event=event.context.cancel_event,
            )

        hooks.register(PreToolUse, configured_pre_tool)
        hooks.register(
            PreToolUse,
            create_approval_hook(
                SessionApprovalHandler(session, self.approvals),
                self.workspace,
                mode=lambda: session.approval_mode,
                manager=session.approvals,
                timeout_seconds=self.config.approval_timeout_seconds,
                effect_resolver=lambda call: (
                    self.mcp_manager.effect_for_tool(call.name)
                ),
                deny_checker=lambda effect, call: (
                    self.computer_service.deny_reason(effect)
                    if self.computer_service is not None
                    else None
                ),
                local_settings=self.local_settings,
            ),
        )

        async def configured_post_tool(event: PostToolUse) -> None:
            await self.hook_manager.post_tool_use(
                session_id=session.session_id,
                call=event.call,
                output=event.output,
                is_error=event.is_error,
                cancel_event=event.context.cancel_event,
            )

        hooks.register(PostToolUse, configured_post_tool)
        stop_state = {"count": 0}

        async def configured_stop(event: Stop):
            decision = await self.hook_manager.stop(
                session_id=session.session_id,
                message=event.message,
                steps=event.steps,
                continuation_count=stop_state["count"],
                cancel_event=self._cancel_event,
            )
            if decision is not None and decision.continue_prompt is not None:
                stop_state["count"] += 1
            return decision

        hooks.register(Stop, configured_stop)
        return hooks

    def _prepare_context(self, session: Session):
        async def prepare(context: Context) -> Context:
            return await self._compact_context(session, context)

        return prepare

    async def _compact_context(
        self,
        session: Session,
        context: Context,
    ) -> Context:
        config = self.config.compaction
        if not config.enabled:
            return context

        rows = rows_from_messages(context.messages)
        active = session.active_compaction
        compaction_id = uuid.uuid4().hex
        started_estimated: int | None = None

        async def on_start(
            resolved_id: str,
            estimated: int,
        ) -> None:
            nonlocal started_estimated
            started_estimated = estimated
            await self._emit_compaction_update(
                compactionId=resolved_id,
                status="in_progress",
                mode="auto",
                estimatedBeforeTokens=estimated,
            )

        try:
            attempt = await attempt_compaction(
                rows,
                active,
                config,
                self._compaction_summarizer(),
                compaction_id=compaction_id,
                on_start=on_start,
            )
        except asyncio.CancelledError:
            if started_estimated is not None:
                await self._emit_compaction_update(
                    compactionId=compaction_id,
                    status="cancelled",
                    mode="auto",
                    estimatedBeforeTokens=started_estimated,
                )
            raise

        if attempt.status == "completed":
            assert attempt.result is not None
            record = attempt.result.record
            await session.commit_compaction(record)
            active = record
            summary_message = attempt.result.summary_message
            after_tokens = build_context_usage(
                context.messages,
                active,
                config,
            ).used_tokens
            await self._emit_compaction_update(
                compactionId=record.id,
                status="completed",
                mode="auto",
                summary=record.summary,
                replacedCount=record.replaced_count,
                estimatedBeforeTokens=record.estimated_tokens,
                estimatedAfterTokens=after_tokens,
            )
        elif attempt.status == "failed":
            cancelled = (
                self._cancel_event is not None
                and self._cancel_event.is_set()
            )
            await self._emit_compaction_update(
                compactionId=attempt.compaction_id,
                status="cancelled" if cancelled else "failed",
                mode="auto",
                error=None if cancelled else attempt.error,
                estimatedBeforeTokens=started_estimated,
            )
            if active is None:
                return context
            summary_message = _summary_message_for_record(active)
        else:
            if active is None:
                return context
            summary_message = _summary_message_for_record(active)

        return Context(
            messages=project_model_messages(
                context.messages,
                active,
                summary_message,
            ),
            system_prompt=context.system_prompt,
            tools=list(context.tools),
        )

    def _compaction_summarizer(
        self,
        instructions: str | None = None,
    ):
        if self.summarize_fn is not None:
            async def summarize(
                folded: Sequence[CompactionRow],
                prior_summary: str,
            ) -> str:
                result = self.summarize_fn(folded, prior_summary)
                if inspect.isawaitable(result):
                    result = await result
                return result

            return summarize

        async def summarize(
            folded: Sequence[CompactionRow],
            prior_summary: str,
        ) -> str:
            return await self._summarize_with_stream(
                folded,
                prior_summary,
                instructions=instructions,
            )

        return summarize

    async def _emit_compaction_update(self, **fields: Any) -> None:
        sink = self.compaction_sink
        if sink is None:
            return
        compaction = {
            key: value
            for key, value in fields.items()
            if value is not None
        }
        try:
            result = sink(
                {
                    "type": "compaction.update",
                    "compaction": compaction,
                }
            )
            if inspect.isawaitable(result):
                await result
        except Exception:
            pass

    async def _summarize_with_stream(
        self,
        folded: Sequence[CompactionRow],
        prior_summary: str,
        *,
        instructions: str | None = None,
    ) -> str:
        messages = build_summarizer_messages(
            folded,
            prior_summary,
            self.config.compaction,
            instructions=instructions,
        )
        if not messages:
            return ""

        system_prompt = (
            messages[0].content
            if messages[0].role == "system"
            else summary_instructions
        )
        timestamp = _now_ms()
        context_messages: list[Message] = []
        for message in messages[1:]:
            if message.role == "user":
                context_messages.append(
                    UserMessage(
                        content=message.content,
                        timestamp=timestamp,
                    )
                )
            elif message.role == "assistant":
                context_messages.append(
                    AssistantMessage(
                        content=[TextContent(message.content)],
                        provider=self.model.provider,
                        model=self.model.id,
                        usage=Usage(),
                        stop_reason="stop",
                        timestamp=timestamp,
                    )
                )

        context = Context(
            system_prompt=system_prompt,
            messages=context_messages,
        )
        try:
            response = await asyncio.wait_for(
                self._run_summary_stream(context),
                timeout=self.config.compaction.summarizer_timeout_seconds,
            )
        except Exception:
            return ""

        if response.stop_reason in ("error", "aborted"):
            return ""
        if any(
            isinstance(block, ToolCall)
            for block in response.content
        ):
            return ""
        return "\n".join(
            block.text
            for block in response.content
            if isinstance(block, TextContent)
        ).strip()

    async def _run_summary_stream(
        self,
        context: Context,
    ) -> AssistantMessage:
        stream = self.stream_fn(
            self.model,
            context,
            StreamOptions(
                max_tokens=self.config.compaction.summarizer_max_tokens,
                cancel_event=self._cancel_event,
            ),
        )
        async for _ in stream:
            pass
        return await stream.result()

    async def _submit_background_task(
        self,
        description: str,
        prompt: str,
        call: ToolCall,
    ):
        if self.background_tasks is None:
            raise RuntimeError("Background tasks are not available")
        session = await self._ensure_session()
        if session.run_id is None:
            raise RuntimeError("Background tasks require an active run")
        return await self.background_tasks.submit(
            session_id=session.session_id,
            workspace_root=self.workspace.root,
            run_id=session.run_id,
            tool_call_id=call.id,
            description=description,
            prompt=prompt,
        )

    async def background_tool_call(
        self,
        call_id: str,
    ) -> BackgroundTaskRecord:
        if self.background_tasks is None:
            raise RuntimeError("Background tasks are not available")
        session = await self._ensure_session()
        if session.run_id is None:
            raise RuntimeError("Background tasks require an active run")
        return await self._command_calls.request_detach(call_id)

    async def continue_background_tasks(
        self,
        tasks: tuple[BackgroundTaskNotice, ...],
        *,
        reasoning: str | None = None,
        on_started: Callable[[], None] | None = None,
    ) -> AssistantMessage:
        if not tasks:
            raise ValueError("No background tasks to continue")
        async with self._prompt_lock:
            session = await self._ensure_session()
            self._cancel_event = asyncio.Event()
            await session.start_background_continuation(tasks)
            if on_started is not None:
                on_started()
            return await self._run_agent(session, reasoning)

    async def prompt(
        self,
        text: str,
        *,
        attachments: Sequence[UserAttachment] = (),
        selections: Sequence[UserSelection] = (),
        active_paths: Sequence[str] = (),
        reasoning: str | None = None,
        display_text: str | None = None,
    ) -> AssistantMessage:
        attachment_refs = tuple(attachments)
        selection_refs = tuple(selections)
        if not text.strip() and not attachment_refs and not selection_refs:
            raise ValueError("prompt must not be empty")
        if len(attachment_refs) > MAX_USER_ATTACHMENTS:
            raise ValueError(
                f"At most {MAX_USER_ATTACHMENTS} attachments are allowed"
            )
        if len(selection_refs) > MAX_USER_SELECTIONS:
            raise ValueError(
                f"At most {MAX_USER_SELECTIONS} selections are allowed"
            )
        if reasoning not in (
            None,
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
        ):
            raise ValueError(
                "reasoning must be one of: low, medium, high, xhigh, max"
            )
        if (
            any(ref.kind == "image" for ref in attachment_refs)
            and self.model.supports_vision is False
        ):
            raise ValueError(IMAGE_UNSUPPORTED_MESSAGE)

        original_text = text
        mention_source = (
            display_text
            if display_text is not None and display_text.strip()
            else original_text
        )
        referenced_files = resolve_file_mentions(
            self.workspace,
            mention_source,
        )
        referenced_context = format_referenced_files(referenced_files)
        custom_commands = (
            load_commands(self.workspace.root).commands
            if text.lstrip().startswith("/")
            else ()
        )
        expanded, custom_command = expand_custom_command(
            text,
            custom_commands,
            max_body_chars=self.config.max_tool_result_chars,
        )
        if custom_command is not None:
            text = expanded
            if display_text is None:
                display_text = original_text.strip()
        else:
            expanded, skill = expand_skill_command(
                text,
                self._skills_for_surface(),
                max_body_chars=self.config.max_tool_result_chars,
            )
            if skill is not None:
                text = expanded
                if display_text is None:
                    display_text = original_text.strip()

        async with self._prompt_lock:
            session = await self._ensure_session()
            self._cancel_event = asyncio.Event()

            content: str | list[TextContent | ImageContent] = text
            if attachment_refs:
                image_blocks = [
                    self.workspace.read_image(ref.relative_path)
                    for ref in attachment_refs
                    if ref.kind == "image"
                ]
                file_notes: list[str] = []
                for ref in attachment_refs:
                    if ref.kind != "file":
                        continue
                    candidate = Path(ref.relative_path)
                    resolved = (
                        candidate
                        if candidate.is_absolute()
                        else self.workspace.resolve(candidate)
                    )
                    if not resolved.is_file():
                        raise ValueError(
                            f"Attachment does not exist: {ref.relative_path}"
                        )
                    if resolved.stat().st_size > MAX_ATTACHMENT_FILE_BYTES:
                        raise ValueError(
                            "Attachment exceeds "
                            f"{MAX_ATTACHMENT_FILE_BYTES} bytes: "
                            f"{ref.relative_path}"
                        )
                    file_notes.append(
                        f"- {resolved} ({ref.media_type})"
                    )

                text_parts: list[str] = []
                if text.strip():
                    text_parts.append(text)
                if file_notes:
                    text_parts.append(
                        "Attached files (use extract_document_text for "
                        "PDF/DOCX/PPTX, or other tools/commands as needed):\n"
                        + "\n".join(file_notes)
                    )
                if referenced_context:
                    text_parts.append(referenced_context)
                if selection_refs:
                    text_parts.append(_selection_context(selection_refs))

                blocks: list[TextContent | ImageContent] = [
                    *image_blocks
                ]
                if text_parts:
                    blocks.append(TextContent("\n\n".join(text_parts)))
                if blocks:
                    content = blocks
            elif selection_refs or referenced_context:
                text_parts = []
                if text.strip():
                    text_parts.append(text)
                if referenced_context:
                    text_parts.append(referenced_context)
                if selection_refs:
                    text_parts.append(_selection_context(selection_refs))
                content = [TextContent("\n\n".join(text_parts))]

            user_message = UserMessage(content=content, timestamp=_now_ms())
            await self.hook_manager.user_prompt_submit(
                session_id=session.session_id,
                prompt=user_message,
                cancel_event=self._cancel_event,
            )
            await session.start_run(
                user_message,
                attachments=attachment_refs,
                selections=selection_refs,
                display_text=(
                    display_text
                    if display_text is not None
                    else text
                ),
            )
            return await self._run_agent(
                session,
                reasoning,
                has_attachments=bool(attachment_refs),
                active_paths=tuple(
                    dict.fromkeys(
                        [
                            *active_paths,
                            *(
                                selection.path
                                for selection in selection_refs
                                if selection.path
                            ),
                            *(
                                ref.relative_path
                                for ref in attachment_refs
                            ),
                            *(
                                file.relative_path
                                for file in referenced_files
                            ),
                        ]
                    )
                ),
            )

    async def regenerate(
        self,
        *,
        reasoning: str | None = None,
    ) -> AssistantMessage:
        if reasoning not in (
            None,
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
        ):
            raise ValueError(
                "reasoning must be one of: low, medium, high, xhigh, max"
            )
        async with self._prompt_lock:
            session = await self._ensure_session()
            if not session.context.messages:
                raise ValueError("Nothing to regenerate")
            self._cancel_event = asyncio.Event()
            await session.start_continuation_run()
            return await self._run_agent(session, reasoning)

    async def compact(
        self,
        *,
        instructions: str | None = None,
        compaction_id: str | None = None,
    ) -> CompactionOutcome:
        """Manually compact the active session without starting a model turn."""
        if self._closed:
            raise RuntimeError("CodingAgent is closed")
        if instructions is not None and not isinstance(instructions, str):
            raise ValueError("instructions must be a string")
        focus = (instructions or "").strip()
        if len(focus) > 4000:
            raise ValueError("instructions must be at most 4000 characters")

        async with self._prompt_lock:
            session = await self._ensure_session()
            if session.run_id is not None:
                raise RuntimeError("Cannot compact while a run is active")
            self._cancel_event = asyncio.Event()
            resolved_id = compaction_id or uuid.uuid4().hex
            rows = rows_from_messages(session.context.messages)
            active = session.active_compaction
            started_estimated: int | None = None

            async def on_start(
                cid: str,
                estimated: int,
            ) -> None:
                nonlocal started_estimated
                started_estimated = estimated
                await self._emit_compaction_update(
                    compactionId=cid,
                    status="in_progress",
                    mode="manual",
                    estimatedBeforeTokens=estimated,
                )

            attempt_task = asyncio.create_task(
                attempt_compaction(
                    rows,
                    active,
                    self.config.compaction,
                    self._compaction_summarizer(focus or None),
                    force=True,
                    compaction_id=resolved_id,
                    keep_last_user_turns=0,
                    on_start=on_start,
                )
            )
            cancel_waiter = asyncio.create_task(
                self._cancel_event.wait()
            )
            try:
                done, _ = await asyncio.wait(
                    {attempt_task, cancel_waiter},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if attempt_task not in done:
                    attempt_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await attempt_task
                    await self._emit_compaction_update(
                        compactionId=resolved_id,
                        status="cancelled",
                        mode="manual",
                        estimatedBeforeTokens=started_estimated,
                    )
                    return CompactionOutcome(
                        status="cancelled",
                        compaction_id=resolved_id,
                        reason="cancelled",
                        estimated_before_tokens=started_estimated,
                    )
                attempt = attempt_task.result()
            except asyncio.CancelledError:
                attempt_task.cancel()
                with suppress(asyncio.CancelledError):
                    await attempt_task
                await self._emit_compaction_update(
                    compactionId=resolved_id,
                    status="cancelled",
                    mode="manual",
                    estimatedBeforeTokens=started_estimated,
                )
                raise
            finally:
                cancel_waiter.cancel()
                with suppress(asyncio.CancelledError):
                    await cancel_waiter

            if attempt.status == "skipped":
                await self._emit_compaction_update(
                    compactionId=resolved_id,
                    status="skipped",
                    mode="manual",
                    reason=attempt.reason,
                    estimatedBeforeTokens=(
                        attempt.estimated_tokens
                        if attempt.estimated_tokens > 0
                        else None
                    ),
                )
                return CompactionOutcome(
                    status="skipped",
                    compaction_id=resolved_id,
                    reason=attempt.reason,
                )
            if attempt.status == "failed":
                await self._emit_compaction_update(
                    compactionId=resolved_id,
                    status="failed",
                    mode="manual",
                    error=attempt.error,
                    estimatedBeforeTokens=started_estimated,
                )
                return CompactionOutcome(
                    status="failed",
                    compaction_id=resolved_id,
                    error=attempt.error,
                    estimated_before_tokens=started_estimated,
                )

            assert attempt.result is not None
            record = attempt.result.record
            await session.commit_manual_compaction(record)
            after_tokens = build_context_usage(
                session.context.messages,
                record,
                self.config.compaction,
            ).used_tokens
            await self._emit_compaction_update(
                compactionId=record.id,
                status="completed",
                mode="manual",
                summary=record.summary,
                replacedCount=record.replaced_count,
                estimatedBeforeTokens=record.estimated_tokens,
                estimatedAfterTokens=after_tokens,
            )
            return CompactionOutcome(
                status="completed",
                compaction_id=record.id,
                record=record,
                estimated_before_tokens=record.estimated_tokens,
                estimated_after_tokens=after_tokens,
            )

    async def _run_agent(
        self,
        session: Session,
        reasoning: str | None,
        *,
        has_attachments: bool = False,
        active_paths: tuple[str, ...] = (),
    ) -> AssistantMessage:
        self.plans.bind(
            session_id=session.session_id,
            run_id=session.run_id,
        )
        if session.run_id is not None:
            self._command_calls.begin_run(
                session.session_id,
                session.run_id,
            )
        plan_mode = session.plan_mode
        tools = await self._create_tools_async(plan_mode=plan_mode)
        prompt = build_system_prompt(
            self.workspace,
            config=self.config,
            tool_names=[tool.definition.name for tool in tools],
            skills=self.skills,
            global_memory_root=self.global_memory_root,
            active_paths=active_paths,
            plan_mode=plan_mode,
        )
        self._record_context_components(prompt, tools)
        session.context.system_prompt = prompt.system_prompt
        hooks = self._create_hooks(session)
        agent = Agent(
            model=self.model,
            stream_fn=self.stream_fn,
            context=session.context,
            tools=tools,
            hooks=hooks,
            options=StreamOptions(
                cancel_event=self._cancel_event,
                reasoning=reasoning,
            ),
            max_steps=self.config.agent_max_steps,
            max_parallel_tools=self.config.agent_max_parallel_tools,
            prepare_context=self._prepare_context(session),
        )
        try:
            result = await agent.run(
                None,
                on_event=session.handle_model_event,
            )
        except AgentLoopLimitError as exc:
            await session.stop_run("max_steps", exc.last_message)
            raise
        except AgentInputBlocked:
            await session.stop_run("input_blocked")
            raise
        finally:
            await self._command_calls.end_run()
            if self.questions is not None:
                await self.questions.cancel_all("Run finished")
            if self.computer_service is not None:
                try:
                    await self.computer_service.stop("run_finished")
                except Exception:
                    pass

        if result.stop_reason == "error" and has_attachments:
            result.error_message = friendly_provider_error(
                result.error_message
            )

        status = (
            "aborted"
            if result.stop_reason == "aborted"
            else "error"
            if result.stop_reason == "error"
            else "completed"
        )
        await session.stop_run(status, result)
        return result

    async def cancel(self) -> None:
        if self._cancel_event is not None:
            self._cancel_event.set()
        if self._session is not None:
            self._session.approvals.cancel_all("Run cancelled")
        if self.questions is not None:
            await self.questions.cancel_all("Run cancelled")

    def set_model(
        self,
        model: Model,
        stream_fn: StreamFunction,
        *,
        context_window_tokens: int | None = None,
        web_client: WebClient | None = None,
    ) -> None:
        if self._closed:
            raise RuntimeError("CodingAgent is closed")
        if context_window_tokens is not None:
            if (
                isinstance(context_window_tokens, bool)
                or not isinstance(context_window_tokens, int)
                or not 1024 <= context_window_tokens <= 10_000_000
            ):
                raise ValueError(
                    "context_window_tokens must be between 1024 and 10000000"
                )
            self.config = replace(
                self.config,
                compaction=replace(
                    self.config.compaction,
                    window_nominal_tokens=context_window_tokens,
                ),
            )
        self.model = model
        self.stream_fn = stream_fn
        self.web_client = web_client
        self.subagents.model = model
        self.subagents.stream_fn = stream_fn
        self.subagents.config = self.config

    async def set_approval_mode(self, mode: ApprovalMode) -> None:
        session = await self._ensure_session()
        await session.set_approval_mode(mode)

    async def get_approval_mode(self) -> ApprovalMode:
        session = await self._ensure_session()
        return session.approval_mode

    def cancel_subagent(self, call_id: str) -> bool:
        return self.subagents.cancel(call_id)

    async def set_plan_mode(self, plan_mode: bool) -> bool:
        session = await self._ensure_session()
        await session.set_plan_mode(plan_mode)
        return plan_mode

    async def get_plan_mode(self) -> bool:
        session = await self._ensure_session()
        return session.plan_mode

    async def set_title(self, title: str) -> str:
        session = await self._ensure_session()
        return await session.set_title(title)

    async def timeline_snapshot(self) -> TimelineSnapshot | None:
        session = self._session
        if session is None:
            return None
        projector = TimelineProjector(session.session_id)
        events = await self.store.load_committed(session.session_id)
        for envelope in events:
            projector.push_committed(envelope)
        if session.run_id is not None:
            for frame in session.frames.snapshot(session.run_id):
                projector.push_frame(frame)
        return projector.snapshot()

    def context_usage(self) -> ContextUsage:
        """Compute context window usage for the active session."""
        session = self._session
        messages = session.context.messages if session is not None else ()
        active_compaction = (
            session.active_compaction if session is not None else None
        )
        return build_context_usage(
            messages,
            active_compaction,
            self.config.compaction,
        )

    def context_breakdown(self) -> ContextBreakdown:
        """Return estimated per-category context usage for the active session."""
        session = self._session
        messages = session.context.messages if session is not None else ()
        active_compaction = (
            session.active_compaction if session is not None else None
        )
        return build_context_breakdown(
            messages,
            active_compaction,
            self.config.compaction,
            prompt_chars=self._prompt_component_chars,
            tool_chars=self._tool_component_chars,
        )

    def prompt_report(self) -> dict[str, Any]:
        """Return the latest prompt composition/budget report."""
        return dict(self._prompt_report)

    def _record_context_components(self, prompt, tools) -> None:
        self._prompt_component_chars = dict(prompt.component_chars)
        report = getattr(prompt, "report", None)
        self._prompt_report = report() if callable(report) else {}
        counts = {"system_tools": 0, "mcp_tools": 0}
        for tool in tools:
            definition = tool.definition
            payload = {
                "name": definition.name,
                "description": definition.description,
                "parameters": definition.parameters,
            }
            chars = len(
                json.dumps(
                    payload,
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
            )
            if definition.name.startswith("mcp_") and "__" in definition.name:
                counts["mcp_tools"] += chars
            else:
                counts["system_tools"] += chars
        self._tool_component_chars = counts

    async def close(self) -> None:
        if self._closed:
            return
        await self.cancel()
        async with self._prompt_lock:
            self._closed = True
        session = self._session
        if session is not None:
            await self.hook_manager.session_end(
                session_id=session.session_id,
                reason="close",
            )
        await self._command_calls.close()
        await self.mcp_manager.close()
        await self.store.close()

    async def __aenter__(self) -> "CodingAgent":
        await self._ensure_session()
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        await self.close()


__all__ = ["CodingAgent", "messages_from_committed_events"]


def _summary_message_for_record(record: CompactionRecord) -> UserMessage:
    return UserMessage(
        content=wrap_summary(record.id, record.summary),
        timestamp=_now_ms(),
    )


def messages_from_committed_events(
    events,
    *,
    workspace: Workspace | None = None,
) -> list[Message]:
    messages: list[Message] = []
    for envelope in events:
        event = envelope.event
        if isinstance(event, UserMessageCommitted):
            messages.append(
                _user_message_with_rehydrated_images(
                    event,
                    workspace,
                )
            )
        elif isinstance(event, AssistantMessageCommitted):
            messages.append(event.message)
        elif isinstance(event, BackgroundTasksCompleted):
            messages.append(
                background_notification_message(event.tasks)
            )
        elif isinstance(event, ToolResultCommitted):
            messages.append(event.result)
    return messages


def _user_message_with_rehydrated_images(
    event: UserMessageCommitted,
    workspace: Workspace | None,
) -> UserMessage:
    message = event.message
    if workspace is None:
        return message
    image_attachments = [
        attachment
        for attachment in event.attachments
        if attachment.kind == "image"
    ]
    if not image_attachments:
        return message
    content = message.content
    if isinstance(content, list) and any(
        isinstance(block, ImageContent) for block in content
    ):
        # Older persisted events still carry the image data.
        return message
    image_blocks: list[ImageContent] = []
    notes: list[str] = []
    for attachment in image_attachments:
        try:
            image_blocks.append(
                workspace.read_image(attachment.relative_path)
            )
        except Exception:
            notes.append(
                f"[image attachment unavailable: {attachment.relative_path}]"
            )
    text_blocks: list[TextContent] = []
    if isinstance(content, str):
        if content.strip():
            text_blocks.append(TextContent(content))
    elif isinstance(content, list):
        text_blocks = [
            block for block in content if isinstance(block, TextContent)
        ]
    if notes:
        note_text = "\n".join(notes)
        if text_blocks:
            text_blocks[-1] = TextContent(
                f"{text_blocks[-1].text}\n\n{note_text}"
            )
        else:
            text_blocks.append(TextContent(note_text))
    blocks: list[TextContent | ImageContent] = [
        *image_blocks,
        *text_blocks,
    ]
    if not blocks:
        return message
    return replace(message, content=blocks)
