// The microphone, camera and speaker used in calls (Teams' device settings),
// remembered on this computer. An empty id means the system's default.
// `noise` is the noise suppression (see denoise.ts).

import { engineSuppression, NOISE_MODES, type NoiseMode } from "./denoise";

export interface DeviceChoice {
  mic: string;
  cam: string;
  speaker: string;
  noise: NoiseMode;
}

const KEY = "ondura.meet.devices";

const NONE: DeviceChoice = { mic: "", cam: "", speaker: "", noise: "auto" };

export function devices(): DeviceChoice {
  try {
    const d: DeviceChoice = { ...NONE, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    if (!NOISE_MODES.includes(d.noise)) d.noise = "auto";
    return d;
  } catch {
    return { ...NONE };
  }
}

export function rememberDevice<K extends keyof DeviceChoice>(kind: K, id: DeviceChoice[K]) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...devices(), [kind]: id }));
  } catch {
    /* not remembered */
  }
}

/** Constraints for the microphone (the chosen one if it is still there). */
export function audioConstraints(): MediaTrackConstraints {
  const { mic: id, noise } = devices();
  return { echoCancellation: true, noiseSuppression: engineSuppression(noise), ...(id ? { deviceId: { ideal: id } } : {}) };
}

export function videoConstraints(): MediaTrackConstraints {
  const id = devices().cam;
  return { width: { ideal: 1280 }, height: { ideal: 720 }, ...(id ? { deviceId: { ideal: id } } : {}) };
}

/** The devices of a kind, with names (known once the call has access). */
export async function listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
  } catch {
    return [];
  }
}

/** Whether this browser engine can choose the speaker. */
export const canChooseSpeaker = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
