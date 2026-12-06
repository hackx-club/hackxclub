import net from "node:net";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Checks whether a string contains raw or URL-encoded null bytes.
 */
export function containsNullByte(value: string): boolean {
  return value.includes("\0") || value.includes("\u0000") || /%00/i.test(value);
}

/**
 * Recursively verifies that an input structure has no null-byte injections.
 */
export function hasNullByteDeep(value: unknown, depth = 0): boolean {
  if (depth > 10 || value === null || value === undefined) return false;
  if (typeof value === "string") return containsNullByte(value);
  if (Array.isArray(value)) return value.some((item) => hasNullByteDeep(item, depth + 1));
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(
      ([k, v]) => containsNullByte(k) || hasNullByteDeep(v, depth + 1),
    );
  }
  return false;
}

function stripDangerousControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code === 0 ||
      (code >= 1 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      continue;
    }
    out += value[i];
  }
  return out;
}

/**
 * Strips HTML tags, script/style payloads, null bytes, and dangerous control characters.
 */
export function sanitizePlainText(input: string, maxLength = 500): string {
  if (!input) return "";
  let cleaned = stripDangerousControlChars(input)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/javascript:/gi, "")
    .replace(/on\w+\s*=/gi, "")
    .trim();

  if (cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).trim();
  }
  return cleaned;
}

/**
 * Encodes HTML special characters to prevent XSS in server-rendered HTML emails and fragments.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"'`/]/g, (char) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
      "`": "&#96;",
      "/": "&#x2F;",
    };
    return entities[char] ?? char;
  });
}

/**
 * Safely encodes a CSV cell and neutralizes Excel/Sheets formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "").replace(/\0/g, "");
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Sanitizes error messages before returning them to clients so internal SQL queries,
 * connection strings, stack traces, file paths, and secrets are never leaked.
 */
export function sanitizeErrorMessage(
  err: unknown,
  fallback = "An unexpected error occurred. Please try again.",
): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (!raw) return fallback;

  const looksInternal =
    /postgres(ql)?:\/\//i.test(raw) ||
    /\b(SELECT|INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b.*\b(FROM|INTO|TABLE|WHERE)\b/i.test(raw) ||
    /\/(home|app|usr|var|etc|tmp)\//i.test(raw) ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EACCES|23505|42P01|42703/i.test(raw) ||
    /(sk_live_|rzp_live_|rzp_test_|fam_|sb_secret_|Bearer\s+[A-Za-z0-9._-]+)/i.test(raw) ||
    raw.includes("\n    at ");

  if (looksInternal) return fallback;

  const clean = sanitizePlainText(raw, 220);
  return clean || fallback;
}

/**
 * Mass assignment prevention: copies only explicitly allowlisted keys from an untrusted object.
 */
export function pickAllowedFields<T extends Record<string, unknown>, K extends keyof T>(
  source: T,
  allowedKeys: readonly K[],
): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      result[key] = source[key];
    }
  }
  return result;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateOrReservedIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  const version = net.isIP(clean);
  if (version === 4) return isPrivateOrReservedIpv4(clean);
  if (version === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) return true;
    const v4MappedPrefix = clean.startsWith("::ffff:")
      ? "::ffff:"
      : clean.startsWith("0:0:0:0:0:ffff:")
        ? "0:0:0:0:0:ffff:"
        : null;
    if (v4MappedPrefix) {
      const mapped = clean.slice(v4MappedPrefix.length);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
      const hexGroups = mapped.split(":");
      if (hexGroups.length === 2 && hexGroups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
        const hi = parseInt(hexGroups[0]!, 16);
        const lo = parseInt(hexGroups[1]!, 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
      return true;
    }
    return false;
  }
  return false;
}

/**
 * SSRF prevention: validates an outbound webhook/API URL is HTTPS, has no embedded credentials,
 * and does not target localhost, internal hostnames, or private/metadata IP ranges.
 */
export function validateSafeOutboundUrl(rawUrl: string): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed || containsNullByte(trimmed)) {
    return { valid: false, error: "Invalid URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Malformed URL." };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, error: "Only HTTPS outbound URLs are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "Embedded credentials in URLs are forbidden." };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { valid: false, error: "Internal or localhost targets are blocked (SSRF protection)." };
  }

  if (isPrivateOrReservedIp(host)) {
    return { valid: false, error: "Private or reserved IP targets are blocked (SSRF protection)." };
  }

  return { valid: true, normalized: parsed.toString() };
}

export interface ValidatedImageResult {
  valid: boolean;
  mimeType?: "image/png" | "image/jpeg" | "image/webp";
  byteLength?: number;
  buffer?: Buffer;
  width?: number;
  height?: number;
  error?: string;
}

function parseImageDimensions(
  buf: Buffer,
  mimeType: "image/png" | "image/jpeg" | "image/webp",
): { width?: number; height?: number } {
  try {
    if (mimeType === "image/png" && buf.length >= 24) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }

    if (mimeType === "image/webp" && buf.length >= 30) {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8 " && buf.length >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunk === "VP8L" && buf.length >= 25) {
        const b0 = buf[21]!;
        const b1 = buf[22]!;
        const b2 = buf[23]!;
        const b3 = buf[24]!;
        return {
          width: 1 + (((b1 & 0x3f) << 8) | b0),
          height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
        };
      }
      if (chunk === "VP8X" && buf.length >= 30) {
        return {
          width: 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)),
          height: 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)),
        };
      }
    }

    if (mimeType === "image/jpeg") {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1]!;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
          return {
            height: buf.readUInt16BE(offset + 5),
            width: buf.readUInt16BE(offset + 7),
          };
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {
    // ignore malformed dimension header
  }
  return {};
}

/**
 * Validates an uploaded base64 image data URL:
 * - Blocks null bytes and non-raster types (SVG, HTML, JS, PDF)
 * - Enforces decoded file size <= maxBytes (default 5MB)
 * - Verifies binary magic bytes match declared PNG/JPEG/WEBP MIME type
 */
export function validateUploadedImageDataUrl(
  dataUrl: string,
  maxBytes = MAX_IMAGE_BYTES,
): ValidatedImageResult {
  if (!dataUrl || typeof dataUrl !== "string") {
    return { valid: false, error: "Payment screenshot is required." };
  }
  if (containsNullByte(dataUrl)) {
    return { valid: false, error: "Invalid file payload (null byte detected)." };
  }

  const match = dataUrl
    .trim()
    .match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return {
      valid: false,
      error: "Only PNG, JPG, or WEBP image screenshots are permitted.",
    };
  }

  const rawMime = match[1]!.toLowerCase();
  const normalizedMime = (rawMime === "image/jpg" ? "image/jpeg" : rawMime) as
    "image/png" | "image/jpeg" | "image/webp";
  const base64Body = match[2]!.replace(/\s+/g, "");

  // Reject oversized base64 before allocating full buffer
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes > maxBytes) {
    return {
      valid: false,
      error: `Payment screenshot exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))}MB.`,
    };
  }

  const buffer = Buffer.from(base64Body, "base64");
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return {
      valid: false,
      error: "Payment screenshot is empty or exceeds the 5MB limit.",
    };
  }

  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  const isJpeg =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

  const isWebp =
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP";

  const magicMatchesMime =
    (normalizedMime === "image/png" && isPng) ||
    (normalizedMime === "image/jpeg" && isJpeg) ||
    (normalizedMime === "image/webp" && isWebp);

  if (!magicMatchesMime) {
    return {
      valid: false,
      error: "Uploaded file content does not match a valid PNG, JPEG, or WEBP image.",
    };
  }

  const dims = parseImageDimensions(buffer, normalizedMime);
  return {
    valid: true,
    mimeType: normalizedMime,
    byteLength: buffer.length,
    buffer,
    width: dims.width,
    height: dims.height,
  };
}
