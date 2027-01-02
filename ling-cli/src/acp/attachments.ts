import { createHash } from "node:crypto";
import { mkdir, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AcpPromptImage } from "./protocol.js";

export const MAX_ACP_IMAGE_ATTACHMENTS = 4;
export const MAX_ACP_IMAGE_BYTES = 4 * 1024 * 1024;
export const ACP_IMAGE_UNSUPPORTED_MESSAGE =
  "The selected model does not support image input. Choose a vision-capable model, or remove the image and try again.";

const ATTACHMENTS_RELATIVE_DIR = ".agents/attachments";
const IMAGE_MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
};
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export interface SidecarImageAttachment {
  relativePath: string;
  name: string;
  mediaType: string;
  kind: "image";
}

export interface SavedAcpImages {
  attachments: SidecarImageAttachment[];
  createdPaths: string[];
}

interface PreparedImage {
  name: string;
  mediaType: string;
  bytes: Buffer;
  relativePath: string;
}

function normalizeImageMime(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase();
  return normalized === "image/jpg" ? "image/jpeg" : normalized;
}

function decodeImage(image: AcpPromptImage, index: number): PreparedImage {
  const mediaType = normalizeImageMime(image.mimeType);
  const extension = IMAGE_MIME_EXTENSIONS[mediaType];
  if (!extension) {
    throw new Error(
      `Unsupported image type at position ${index + 1}: ${
        image.mimeType || "unknown"
      }. Supported image types are PNG, JPEG, WebP, GIF, and BMP.`,
    );
  }
  const compact = image.data.replace(/\s+/g, "");
  if (
    !compact ||
    compact.length % 4 !== 0 ||
    !BASE64_PATTERN.test(compact)
  ) {
    throw new Error(`Image content at position ${index + 1} is not valid base64.`);
  }
  const padding = compact.endsWith("==")
    ? 2
    : compact.endsWith("=")
      ? 1
      : 0;
  const estimatedBytes = (compact.length / 4) * 3 - padding;
  if (estimatedBytes < 1) {
    throw new Error(`Image at position ${index + 1} is empty.`);
  }
  if (estimatedBytes > MAX_ACP_IMAGE_BYTES) {
    throw new Error(
      `Image at position ${index + 1} exceeds the ${
        MAX_ACP_IMAGE_BYTES / (1024 * 1024)
      } MB limit.`,
    );
  }
  const bytes = Buffer.from(compact, "base64");
  if (bytes.byteLength !== estimatedBytes) {
    throw new Error(`Image content at position ${index + 1} is not valid base64.`);
  }
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const name = `orca-${digest}${extension}`;
  return {
    name,
    mediaType,
    bytes,
    relativePath: `${ATTACHMENTS_RELATIVE_DIR}/${name}`,
  };
}

function isAlreadyExists(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EEXIST"
  );
}

/** Validate every image, then write content-addressed copies under .agents/attachments. */
export async function saveAcpImages(
  cwd: string,
  images: readonly AcpPromptImage[],
): Promise<SavedAcpImages> {
  if (images.length > MAX_ACP_IMAGE_ATTACHMENTS) {
    throw new Error(
      `At most ${MAX_ACP_IMAGE_ATTACHMENTS} image attachments are allowed per message.`,
    );
  }
  if (images.length === 0) {
    return { attachments: [], createdPaths: [] };
  }
  const prepared = images.map((image, index) => decodeImage(image, index));
  const root = path.resolve(cwd);
  const directory = path.resolve(root, ".agents", "attachments");
  const inside = path.relative(root, directory);
  if (!inside || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    throw new Error("Attachment directory escapes the workspace.");
  }
  const createdPaths: string[] = [];
  const attachments: SidecarImageAttachment[] = [];
  try {
    await mkdir(directory, { recursive: true });
    for (const item of prepared) {
      const absolute = path.join(directory, item.name);
      let created = false;
      try {
        await writeFile(absolute, item.bytes, {
          flag: "wx",
          mode: 0o600,
        });
        created = true;
      } catch (error) {
        if (!isAlreadyExists(error)) {
          throw error;
        }
      }
      if (created) {
        createdPaths.push(item.relativePath);
      }
      attachments.push({
        relativePath: item.relativePath,
        name: item.name,
        mediaType: item.mediaType,
        kind: "image",
      });
    }
  } catch (error) {
    await cleanupAcpImages(cwd, createdPaths);
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to save image attachment: ${detail}`);
  }
  return { attachments, createdPaths };
}

/** Remove image files created for a prompt that failed before the sidecar accepted it. */
export async function cleanupAcpImages(
  cwd: string,
  createdPaths: readonly string[],
): Promise<void> {
  const root = path.resolve(cwd);
  for (const relativePath of createdPaths) {
    if (!relativePath.startsWith(`${ATTACHMENTS_RELATIVE_DIR}/`)) {
      continue;
    }
    await unlink(path.resolve(root, relativePath)).catch(() => undefined);
  }
  if (createdPaths.length > 0) {
    await rmdir(path.join(root, ...ATTACHMENTS_RELATIVE_DIR.split("/"))).catch(
      () => undefined,
    );
  }
}
