import { randomBytes, timingSafeEqual } from "node:crypto";
import { DomainError } from "./core.mjs";

const MAX_FRAME_BYTES = 240000;
const FRAME_TTL_MS = 4000;
const SHARE_MINUTES = new Set([30,120,240,480]);
const FRAME_GAP_MS = 180;

/**
 * Owner-only, consent-driven, ephemeral JPEG screen previews. A human on
 * the laptop must click the native getDisplayMedia picker. No OS capture
 * hooks, automation, background screenshots, disk storage or remote input.
 */
export class ScreenShare {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.active = null;
    this.endedReason = "not_started";
  }
  status() {
    const s = this.active;
    if (!s) return { supported: true, capturing: false, fresh: false, reason: this.endedReason };
    if (this.now() >= s.expiresAt) {
      this.active = null;
      this.endedReason = "expired";
      return { supported: true, capturing: false, fresh: false, reason: this.endedReason };
    }
    return {
      supported: true, capturing: true,
      fresh: !!s.frame && this.now() - s.lastFrameAt < FRAME_TTL_MS,
      reason: !s.frame ? "waiting_for_first_frame" : this.now() - s.lastFrameAt >= FRAME_TTL_MS ? "stale_frame" : "live",
      captureId: s.captureId,
      durationMinutes: s.durationMinutes,
      startedAt: new Date(s.startedAt).toISOString(),
      displaySurface: s.displaySurface,
      sourceWidth: s.sourceWidth,
      sourceHeight: s.sourceHeight,
      lastFrameAt: s.lastFrameAt ? new Date(s.lastFrameAt).toISOString() : null,
      expiresAt: new Date(s.expiresAt).toISOString(),
      frameSequence: s.sequence,
      estimatedFps: s.averageFrameGapMs != null
        ? Math.round(10000 / s.averageFrameGapMs) / 10 : null,
      mode: "view_only_consent_screen_frames",
    };
  }
  start({displaySurface = "unknown", sourceWidth = 0, sourceHeight = 0, durationMinutes = 30} = {}) {
    if (!SHARE_MINUTES.has(durationMinutes)) throw new DomainError(400, "Choose a screen-share duration of 30, 120, 240 or 480 minutes");
    if (!["monitor", "window", "browser", "unknown"].includes(displaySurface) ||
      !Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) ||
      sourceWidth < 0 || sourceWidth > 16000 ||
      sourceHeight < 0 || sourceHeight > 16000) {
      throw new DomainError(400, "Invalid selected screen metadata");
    }
    this.status(); // prune expired streams
    if (this.active) throw new DomainError(409,
      "A screen-sharing session is already active. Stop it before starting another.");
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    this.active = {
      token, captureId: randomBytes(16).toString("hex"), startedAt: now, durationMinutes, expiresAt: now + durationMinutes * 60 * 1000,
      lastFrameAt: 0, frame: null, sequence: 0,
      displaySurface, sourceWidth, sourceHeight,
      averageFrameGapMs: null,
    };
    return { captureToken: token, ...this.status() };
  }
  stop() {
    this.status();
    if (this.active) this.endedReason = "stopped";
    this.active = null;
    return this.status();
  }
  frame() {
    const status = this.status();
    if (!status.capturing || !status.fresh)
      throw new DomainError(404, "No fresh, consented screen frame available");
    return { bytes: this.active.frame, sequence: this.active.sequence, captureId: this.active.captureId };
  }
  // Returns null only when a client already has the newest live frame.
  // Never treats a stale frame as available, even if sequence matches.
  frameSince(sequence, captureId = null) {
    const frame = this.frame();
    return (captureId == null || captureId === frame.captureId) &&
      Number.isSafeInteger(sequence) && sequence >= 0 &&
      sequence === frame.sequence ? null : frame;
  }
  publish(token, bytes) {
    const status = this.status();
    if (!status.capturing) throw new DomainError(409, "No active screen capture");
    if (typeof token !== "string" || token.length !== this.active.token.length ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(this.active.token)))
      throw new DomainError(403, "Invalid capture-session token");
    if (!Buffer.isBuffer(bytes) || bytes.length < 60 ||
        bytes.length > MAX_FRAME_BYTES ||
        bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
        bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9)
      throw new DomainError(400, "Expected a bounded JPEG image");
    const now = this.now();
    if (now - this.active.lastFrameAt < FRAME_GAP_MS)
      throw new DomainError(429, "Screen updates are arriving faster than the supported capture rate (180 ms minimum)");
    if (this.active.lastFrameAt > 0) {
      const interval = now - this.active.lastFrameAt;
      this.active.averageFrameGapMs = this.active.averageFrameGapMs == null
        ? interval : this.active.averageFrameGapMs * .7 + interval * .3;
    }
    this.active.frame = Buffer.from(bytes);
    this.active.lastFrameAt = now;
    this.active.sequence += 1;
    return { accepted: true, frameSequence: this.active.sequence };
  }
  static get maxFrameBytes() { return MAX_FRAME_BYTES; }
}
