import { describe, expect, it } from "vitest";
import {
  registrationSchema,
  generateTicketCode,
} from "@/routes/register";
import { calculateTicketPrice } from "@/content/site-content";

const ok = {
  name: "Asha",
  college: "IIT",
  phone: "9876543210",
  email: "a@b.co",
  team_size: "2",
  track: "Track 1",
  event_slug: "hackx-1-0",
  team_members: ["Bob"],
  transaction_id: "TEST-TXN-499X",
  payment_screenshot: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};

describe("registration form & ticket pricing", () => {
  it("accepts a complete registration with payment details", () => {
    expect(registrationSchema.safeParse(ok).success).toBe(true);
  });

  it("calculates correct ₹499 per participant pricing", () => {
    expect(calculateTicketPrice(1)).toBe(499);
    expect(calculateTicketPrice(2)).toBe(998);
    expect(calculateTicketPrice(3)).toBe(1497);
    expect(calculateTicketPrice(4)).toBe(1996);
  });

  it("requires transaction_id", () => {
    expect(registrationSchema.safeParse({ ...ok, transaction_id: "" }).success).toBe(false);
  });

  it("requires payment_screenshot", () => {
    expect(registrationSchema.safeParse({ ...ok, payment_screenshot: "" }).success).toBe(false);
  });

  it("rejects a team larger than 4", () => {
    expect(registrationSchema.safeParse({ ...ok, team_size: "5" }).success).toBe(false);
  });

  it("allows registering with no specific event", () => {
    expect(
      registrationSchema.safeParse({ ...ok, event_slug: "general", track: undefined }).success,
    ).toBe(true);
  });

  it("rejects an unknown event", () => {
    expect(registrationSchema.safeParse({ ...ok, event_slug: "hackx-9" }).success).toBe(false);
  });

  it("rejects a bad email", () => {
    expect(registrationSchema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
  });

  it("generates an identifiable ticket code starting with HX-", () => {
    const code = generateTicketCode();
    expect(code).toMatch(/^HX-[A-Z0-9]{6}$/);
  });
});
