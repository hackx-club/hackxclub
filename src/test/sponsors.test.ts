import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sponsors } from "@/content/site-content";

describe("Confirmed sponsors", () => {
  it("lists Professional Study Point with a logo the marquee can find", () => {
    expect(sponsors.find((s) => s.name === "Professional Study Point")).toMatchObject({
      logo: "psp",
      tagline: "Making education simple and clear",
    });
  });

  it("lists Surfersway with a vector logo", () => {
    expect(sponsors.find((s) => s.name === "Surfersway")?.logo).toBe("surfersway");
    expect(existsSync(resolve(process.cwd(), "src/assets/sponsor-surfersway.svg"))).toBe(true);
  });

  it("keeps the sponsor logo file in the project so any host can serve it", () => {
    expect(existsSync(resolve(process.cwd(), "src/assets/sponsor-psp.webp"))).toBe(true);
  });
});
