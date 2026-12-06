import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateUploadedImageDataUrl } from "./security.server";

const execFileAsync = promisify(execFile);

export type OcrVerificationStatus = "verified" | "review_needed" | "unverified";

export interface ScreenshotOcrResult {
  /** Whether the file itself passed strict security & image format checks */
  fileValid: boolean;
  /** Non-strict advisory OCR verdict */
  ocrStatus: OcrVerificationStatus;
  confidence: number;
  width?: number;
  height?: number;
  mimeType?: string;
  extractedText?: string;
  matchedKeywords: string[];
  utrMatched: boolean;
  amountMatched: boolean;
  notes: string;
  error?: string;
}

const PAYMENT_KEYWORDS = [
  "upi",
  "utr",
  "transaction",
  "txn",
  "paid",
  "payment",
  "successful",
  "success",
  "completed",
  "debited",
  "google pay",
  "gpay",
  "phonepe",
  "paytm",
  "famapp",
  "fam",
  "razorpay",
  "bhim",
  "inr",
  "rs",
  "₹",
  "santhosh",
  "hackx",
];

function computeByteDiversityScore(buf: Buffer): number {
  const sampleLen = Math.min(buf.length, 16384);
  const seen = new Set<number>();
  for (let i = 0; i < sampleLen; i++) {
    seen.add(buf[i]!);
  }
  return seen.size;
}

async function runOptionalTesseractOcr(
  buffer: Buffer,
  mimeType: "image/png" | "image/jpeg" | "image/webp",
): Promise<string | null> {
  if (process.env["DISABLE_TESSERACT_OCR"] === "true") return null;

  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const tmpFile = path.join(
    os.tmpdir(),
    `hx_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`,
  );

  try {
    fs.writeFileSync(tmpFile, buffer);
    const { stdout } = await execFileAsync("tesseract", [tmpFile, "stdout", "--psm", "6"], {
      timeout: 4000,
      maxBuffer: 256 * 1024,
    });
    return (stdout || "").trim();
  } catch {
    // Tesseract CLI is optional; gracefully fall back to structural/heuristic checks
    return null;
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Evaluates OCR text + image structure against payment receipt expectations.
 * Designed as a non-strict validation layer: blocks spoofed/corrupt/oversized files
 * while flagging low-confidence or blank FamGateway screenshots as `review_needed`.
 */
export async function analyzePaymentScreenshot(params: {
  dataUrl: string;
  expectedUtr?: string;
  expectedAmount?: number;
  gateway?: "famgateway" | "razorpay" | "manual";
  ocrTextOverride?: string;
}): Promise<ScreenshotOcrResult> {
  const imgCheck = validateUploadedImageDataUrl(params.dataUrl);
  if (!imgCheck.valid || !imgCheck.buffer || !imgCheck.mimeType) {
    return {
      fileValid: false,
      ocrStatus: "review_needed",
      confidence: 0,
      matchedKeywords: [],
      utrMatched: false,
      amountMatched: false,
      notes: imgCheck.error || "Invalid payment screenshot file.",
      error: imgCheck.error || "Invalid payment screenshot file.",
    };
  }

  const notes: string[] = [];
  let confidence = 35; // baseline for valid PNG/JPEG/WEBP magic bytes

  const diversity = computeByteDiversityScore(imgCheck.buffer);
  const width = imgCheck.width;
  const height = imgCheck.height;

  if (width && height) {
    if (width < 120 || height < 120) {
      notes.push(`Low resolution image (${width}x${height})`);
      confidence -= 15;
    } else {
      confidence += 15;
    }
  }

  if (diversity < 24 || imgCheck.byteLength! < 512) {
    notes.push("Very low visual entropy (possible blank or synthetic image)");
    confidence -= 20;
  } else {
    confidence += 15;
  }

  const ocrText =
    params.ocrTextOverride !== undefined
      ? params.ocrTextOverride
      : await runOptionalTesseractOcr(imgCheck.buffer, imgCheck.mimeType);

  let matchedKeywords: string[] = [];
  let utrMatched = false;
  let amountMatched = false;

  if (ocrText !== null) {
    const lowerText = ocrText.toLowerCase();
    matchedKeywords = PAYMENT_KEYWORDS.filter((kw) => lowerText.includes(kw));

    if (matchedKeywords.length >= 2) {
      confidence += 20;
      notes.push(`OCR detected payment terms (${matchedKeywords.slice(0, 4).join(", ")})`);
    } else if (matchedKeywords.length === 1) {
      confidence += 10;
      notes.push(`OCR detected 1 payment term (${matchedKeywords[0]})`);
    } else {
      notes.push("OCR did not detect standard UPI/payment receipt keywords");
    }

    const cleanUtr = (params.expectedUtr || "").trim().toLowerCase();
    if (cleanUtr) {
      const compactText = lowerText.replace(/[\s-]/g, "");
      const suffix = cleanUtr.length >= 6 ? cleanUtr.slice(-6) : cleanUtr;
      if (compactText.includes(cleanUtr) || compactText.includes(suffix)) {
        utrMatched = true;
        confidence += 20;
        notes.push("UTR/reference matched in screenshot OCR");
      } else {
        notes.push("UTR not clearly read by OCR (manual check advised)");
      }
    }

    if (params.expectedAmount && params.expectedAmount > 0) {
      const amtStr = String(Math.round(params.expectedAmount));
      if (lowerText.includes(amtStr)) {
        amountMatched = true;
        confidence += 10;
        notes.push(`Amount ₹${amtStr} matched in screenshot OCR`);
      }
    }
  } else {
    notes.push("Structural image validation passed (Tesseract OCR engine unavailable on host)");
  }

  confidence = Math.max(0, Math.min(100, confidence));

  let ocrStatus: OcrVerificationStatus;
  if (ocrText !== null) {
    ocrStatus =
      utrMatched || (matchedKeywords.length >= 2 && confidence >= 70)
        ? "verified"
        : "review_needed";
  } else {
    // Non-strict without local Tesseract: flag tiny/low-entropy images as review_needed, otherwise unverified
    ocrStatus =
      (width && height && (width < 120 || height < 120)) || diversity < 24
        ? "review_needed"
        : "unverified";
  }

  // Razorpay already verified cryptographically; keep OCR purely informational
  if (params.gateway === "razorpay" && ocrStatus === "unverified") {
    ocrStatus = "verified";
  }

  return {
    fileValid: true,
    ocrStatus,
    confidence,
    width,
    height,
    mimeType: imgCheck.mimeType,
    extractedText: ocrText ?? undefined,
    matchedKeywords,
    utrMatched,
    amountMatched,
    notes: notes.join("; "),
  };
}
