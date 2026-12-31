export const USAGE = `Ling terminal client

Usage:
  ling [options]
  ling acp            Serve the Agent Client Protocol on stdio (used by Orca's native chat)

Options:
  -w, --workspace PATH     Workspace to open (default: current directory)
      --resume, --continue Open the most recent session in this workspace
      --mode MODE          manual | accept-write | auto | plan
      --provider ID        Override the configured provider
      --model NAME         Override the configured model (or provider/model)
      --effort LEVEL       low | medium | high | xhigh | max
      --api PROTOCOL       openai-completions | openai-responses | anthropic-messages
      --base-url URL       Override the configured API base URL
      --storage-root PATH  Use a separate Ling state root (debug only)
      --debug-log PATH     Write sanitized NDJSON diagnostics
      --python PATH        Python interpreter for a source sidecar
      --prompt TEXT        Start the session with this task (keeps the TUI running)
      --check              Start the sidecar, handshake, and exit
      --no-color           Disable color output
  -h, --help               Show this help
  -v, --version            Show the version

Run \`ling\` in a workspace to open the terminal chat. Use \`ling --check\`
to verify the sidecar and configuration without calling the model.`;

export interface ParsedArgs {
  workspace?: string;
  mode?: string;
  provider?: string;
  model?: string;
  effort?: string;
  api?: string;
  baseUrl?: string;
  storageRoot?: string;
  debugLog?: string;
  python?: string;
  prompt?: string;
  resume: boolean;
  check: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    resume: false,
    check: false,
    noColor: false,
    help: false,
    version: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = (): string => {
      const next = argv[index + 1];
      if (next === undefined) {
        throw new Error(`Missing value for ${arg}.`);
      }
      index += 1;
      return next;
    };
    switch (arg) {
      case "-w":
      case "--workspace":
        parsed.workspace = value();
        break;
      case "--resume":
      case "--continue":
        parsed.resume = true;
        break;
      case "--mode":
        parsed.mode = value();
        break;
      case "--provider":
        parsed.provider = value();
        break;
      case "--model":
        parsed.model = value();
        break;
      case "--effort":
        parsed.effort = value();
        break;
      case "--api":
        parsed.api = value();
        break;
      case "--base-url":
        parsed.baseUrl = value();
        break;
      case "--storage-root":
        parsed.storageRoot = value();
        break;
      case "--debug-log":
        parsed.debugLog = value();
        break;
      case "--python":
        parsed.python = value();
        break;
      case "--prompt": {
        const prompt = value();
        if (prompt.trim() === "") {
          throw new Error("--prompt requires a non-empty value.");
        }
        parsed.prompt = prompt;
        break;
      }
      case "--check":
        parsed.check = true;
        break;
      case "--no-color":
        parsed.noColor = true;
        break;
      case "-h":
      case "--help":
        parsed.help = true;
        break;
      case "-v":
      case "--version":
        parsed.version = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown option: ${arg}.`);
        }
        throw new Error(
          `Unexpected argument: ${arg}. Use --help for usage.`,
        );
    }
  }
  if (parsed.prompt !== undefined && parsed.check) {
    throw new Error("--prompt cannot be combined with --check.");
  }
  return parsed;
}
