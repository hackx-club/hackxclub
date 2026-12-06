import { describe, it, expect } from "vitest";
import { registrationSchema } from "@/routes/register";
import { schema as contactSchema } from "@/routes/contact";
import {
  containsNullByte,
  escapeCsvCell,
  escapeHtml,
  hasNullByteDeep,
  pickAllowedFields,
  sanitizeErrorMessage,
  sanitizePlainText,
  validateSafeOutboundUrl,
  validateUploadedImageDataUrl,
} from "@/lib/security.server";

const VALID_1X1_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const validRegistration = {
  name: "Asha Kumar",
  college: "PSG Tech",
  phone: "9876543210",
  email: "asha@example.com",
  team_size: 2,
  event_slug: "hackx-1-0" as const,
  track: "AI & Automation",
  team_members: ["Bob"],
  payment_gateway: "famgateway" as const,
  transaction_id: "432109876543",
  payment_screenshot: VALID_1X1_PNG,
};

describe("Security Hardening & Malicious Payload Regression Tests", () => {
  it("blocks mass assignment on registration and contact schemas", () => {
    const massAssignReg = {
      ...validRegistration,
      payment_status: "confirmed",
      role: "admin",
      amount: 1,
    };
    expect(registrationSchema.safeParse(massAssignReg).success).toBe(false);

    const massAssignContact = {
      name: "Bob",
      email: "bob@example.com",
      message: "Hello",
      isAdmin: true,
    };
    expect(contactSchema.strict().safeParse(massAssignContact).success).toBe(false);

    const picked = pickAllowedFields(
      massAssignReg as Record<string, unknown>,
      ["name", "email"] as const,
    );
    expect(picked).toEqual({ name: "Asha Kumar", email: "asha@example.com" });
    expect("payment_status" in picked).toBe(false);
  });

  it("enforces required fields and Zod validation constraints", () => {
    expect(registrationSchema.safeParse({ ...validRegistration, name: "" }).success).toBe(false);
    expect(registrationSchema.safeParse({ ...validRegistration, email: "bad" }).success).toBe(
      false,
    );
    expect(registrationSchema.safeParse({ ...validRegistration, phone: "abc" }).success).toBe(
      false,
    );
    expect(registrationSchema.safeParse({ ...validRegistration, team_size: 9 }).success).toBe(
      false,
    );
    expect(
      registrationSchema.safeParse({ ...validRegistration, payment_gateway: "evil" }).success,
    ).toBe(false);
  });

  it("prevents null byte injection across strings, nested payloads, and files", () => {
    expect(containsNullByte("file.png\0.exe")).toBe(true);
    expect(containsNullByte("ticket%00admin")).toBe(true);
    expect(hasNullByteDeep({ user: { name: "Asha", notes: ["ok", "bad\u0000payload"] } })).toBe(
      true,
    );
    expect(hasNullByteDeep(validRegistration)).toBe(false);

    const nullByteImg = `${VALID_1X1_PNG}\0`;
    expect(validateUploadedImageDataUrl(nullByteImg).valid).toBe(false);
  });

  it("sanitizes XSS payloads and encodes HTML & CSV outputs safely", () => {
    const xssPayload = `<script>alert("xss")</script><img src=x onerror=alert(1)>Asha javascript:evil()`;
    const cleaned = sanitizePlainText(xssPayload);
    expect(cleaned).not.toContain("<script");
    expect(cleaned).not.toContain("onerror=");
    expect(cleaned).not.toContain("javascript:");
    expect(cleaned).toContain("Asha");

    const encoded = escapeHtml(`<script>alert('1')</script>`);
    expect(encoded).toBe("&lt;script&gt;alert(&#39;1&#39;)&lt;&#x2F;script&gt;");

    // CSV formula injection prevention
    expect(escapeCsvCell("=CMD|'/C calc'!A0")).toBe(`"'=CMD|'/C calc'!A0"`);
    expect(escapeCsvCell("+1+1")).toBe(`"'+1+1"`);
    expect(escapeCsvCell("-2+3")).toBe(`"'-2+3"`);
    expect(escapeCsvCell("@SUM(A1:A2)")).toBe(`"'@SUM(A1:A2)"`);
  });

  it("blocks SVG/HTML/spoofed file types and enforces file size limits", () => {
    const svgXss = `data:image/svg+xml;base64,${Buffer.from("<svg onload=alert(1)/>").toString("base64")}`;
    expect(validateUploadedImageDataUrl(svgXss).valid).toBe(false);

    const htmlSpoofedAsPng = `data:image/png;base64,${Buffer.from("<html><script>alert(1)</script></html>").toString("base64")}`;
    const spoofRes = validateUploadedImageDataUrl(htmlSpoofedAsPng);
    expect(spoofRes.valid).toBe(false);
    expect(spoofRes.error).toContain("does not match");

    // Valid PNG passes magic-byte & dimension check
    const pngRes = validateUploadedImageDataUrl(VALID_1X1_PNG);
    expect(pngRes.valid).toBe(true);
    expect(pngRes.mimeType).toBe("image/png");
    expect(pngRes.width).toBe(1);
    expect(pngRes.height).toBe(1);

    // Oversized image rejected
    const tooLargeRes = validateUploadedImageDataUrl(VALID_1X1_PNG, 10);
    expect(tooLargeRes.valid).toBe(false);
  });

  it("sanitizes internal error messages to prevent secret/SQL/path leakage", () => {
    expect(
      sanitizeErrorMessage(
        new Error("connect ECONNREFUSED postgresql://postgres:secret@172.22.0.2:5432/hackxclub"),
      ),
    ).toBe("An unexpected error occurred. Please try again.");

    expect(
      sanitizeErrorMessage(
        new Error("SELECT * FROM public.registrations WHERE id = 1 failed at /app/src/db.ts"),
      ),
    ).toBe("An unexpected error occurred. Please try again.");

    expect(sanitizeErrorMessage(new Error("Invalid Razorpay signature."))).toBe(
      "Invalid Razorpay signature.",
    );
  });

  it("prevents SSRF attacks targeting private, loopback, metadata, and non-HTTPS URLs", () => {
    const blockedUrls = [
      "http://famgateway.in/webhook",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/internal",
      "https://172.16.0.1/internal",
      "https://192.168.1.10/admin",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[::ffff:169.254.169.254]/latest/meta-data/",
      "https://user:pass@example.com/hook",
      "https://metadata.google.internal/computeMetadata/v1/",
    ];

    for (const url of blockedUrls) {
      expect(validateSafeOutboundUrl(url).valid).toBe(false);
    }

    const allowed = validateSafeOutboundUrl("https://hackx.club/api/webhooks/famgateway");
    expect(allowed.valid).toBe(true);
  });

  it("rejects SQL injection payloads safely via schema and parameter constraints", () => {
    const sqliPayloads = [
      "'; DROP TABLE registrations; --",
      "1' OR '1'='1",
      "admin@test.com' UNION SELECT * FROM pg_shadow --",
    ];
    for (const sqli of sqliPayloads) {
      expect(registrationSchema.safeParse({ ...validRegistration, email: sqli }).success).toBe(
        false,
      );
      expect(registrationSchema.safeParse({ ...validRegistration, phone: sqli }).success).toBe(
        false,
      );
    }
  });
});
