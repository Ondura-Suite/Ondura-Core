// The microphone, camera and speaker used in calls (Teams' device settings),
// remembered on this computer. An empty id means the system's default.

export interface DeviceChoice {
  mic: string;
  cam: string;
  speaker: string;
}

const KEY = "ondura.meet.devices";

export function devices(): DeviceChoice {
  try {
    return { mic: "", cam: "", speaker: "", ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { mic: "", cam: "", speaker: "" };
  }
}

export function rememberDevice(kind: keyof DeviceChoice, id: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...devices(), [kind]: id }));
  } catch {
    /* not remembered */
  }
}

/** Constraints for the microphone (the chosen one if it is still there). */
export function audioConstraints(): MediaTrackConstraints {
  const id = devices().mic;
  return { echoCancellation: true, noiseSuppression: true, ...(id ? { deviceId: { ideal: id } } : {}) };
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
