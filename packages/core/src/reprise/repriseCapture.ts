import { checkSecureField, evaluateIngestFilter } from "../security/ingestFilter.js";
import type { ExclusionRules, IngestCandidate, IngestFilterResult } from "../types.js";
import type { NativeCaptureContext } from "./nativeCaptureWriter.js";

/** What the owner knows before it acquires anything. The password field state means the same as at the writer, and is not optional. */
export type CapturePreflight = Omit<IngestCandidate, "kind"> & Pick<NativeCaptureContext, "secureFieldActive">;

export interface RepriseCaptureConfig {
  enabled: boolean;
  captureScreen: boolean;
  captureAudio: boolean;
  intervalSeconds: number;
}

export interface RepriseCaptureStatus {
  /** The user's preference. Does not mean anything is being recorded. */
  enabled: boolean;
  /** True only while a native backend is recording; always false in the staged build. */
  capturing: boolean;
  stage: "staged";
  platform: string;
  platformSupported: boolean;
  nativeBackendAvailable: boolean;
  /** Solum is incognito. Nothing may be captured until the user leaves that, whatever `enabled` says. */
  incognito: boolean;
  requiredPermissions: string[];
  note: string;
  config: RepriseCaptureConfig;
}

export interface RepriseCaptureOptions {
  /** Read on every check so rule changes apply immediately. */
  getRules: () => ExclusionRules;
  /** Whether a capture is left out while a password field is active. Without it, it is. */
  skipSecureFields?: () => boolean;
  /** Read on every check too, and before any other one. */
  incognito?: () => boolean;
  /** The disk is almost full. Read on every check too. */
  noSpace?: () => boolean;
  config?: Partial<RepriseCaptureConfig>;
  platform?: string;
}

const DEFAULT_CONFIG: RepriseCaptureConfig = {
  enabled: false,
  captureScreen: true,
  captureAudio: false,
  intervalSeconds: 10,
};

const PLATFORM_PERMISSIONS: Readonly<Record<string, string[]>> = {
  darwin: ["Screen & System Audio Recording", "Microphone"],
  win32: ["Microphone"],
  linux: ["Desktop portal screen sharing"],
};

/** Settings and policy for built-in capture. The native recording backend is not implemented yet. */
export class RepriseCaptureController {
  private config: RepriseCaptureConfig;
  private readonly getRules: () => ExclusionRules;
  private readonly skipSecureFields: () => boolean;
  private readonly incognito: () => boolean;
  private readonly noSpace: () => boolean;
  private readonly platform: string;

  constructor(options: RepriseCaptureOptions) {
    this.getRules = options.getRules;
    this.skipSecureFields = options.skipSecureFields ?? (() => true);
    this.incognito = options.incognito ?? (() => false);
    this.noSpace = options.noSpace ?? (() => false);
    this.platform = options.platform ?? process.platform;
    this.config = { ...DEFAULT_CONFIG };
    this.updateConfig(options.config ?? {});
  }

  enable(): RepriseCaptureStatus {
    return this.updateConfig({ enabled: true });
  }

  disable(): RepriseCaptureStatus {
    return this.updateConfig({ enabled: false });
  }

  updateConfig(patch: Partial<RepriseCaptureConfig>): RepriseCaptureStatus {
    const next = { ...this.config, ...patch };
    if (!Number.isFinite(next.intervalSeconds) || next.intervalSeconds < 1) {
      throw new RangeError("intervalSeconds must be at least 1.");
    }
    this.config = next;
    return this.status();
  }

  /** A backend must call this before reading pixels or audio from the source app. */
  shouldCapture(candidate: CapturePreflight): IngestFilterResult {
    if (this.incognito()) return { allowed: false, matchedRule: "capture:incognito" };
    if (!this.config.enabled) return { allowed: false, matchedRule: "capture:disabled" };
    if (this.noSpace()) return { allowed: false, matchedRule: "capture:disk" };
    const secureField = checkSecureField(candidate.secureFieldActive, this.skipSecureFields());
    return secureField.allowed ? evaluateIngestFilter({ ...candidate, kind: "capture" }, this.getRules()) : secureField;
  }

  status(): RepriseCaptureStatus {
    const permissions = PLATFORM_PERMISSIONS[this.platform];
    return {
      enabled: this.config.enabled,
      capturing: false,
      stage: "staged",
      platform: this.platform,
      platformSupported: permissions !== undefined,
      nativeBackendAvailable: false,
      incognito: this.incognito(),
      requiredPermissions: [...(permissions ?? [])],
      note: permissions
        ? "Native capture is not available in this build. Preferences are kept, but nothing is recorded."
        : `Capture is not planned for platform "${this.platform}".`,
      config: { ...this.config },
    };
  }
}
