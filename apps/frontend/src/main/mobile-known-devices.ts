/**
 * The phones and simulators the main process last listed, so that a launch
 * or a capture asked by the renderer runs on one of them (rule S6: the
 * renderer is not trusted). A device's id becomes an argument of
 * `emulator -avd`, `adb -s` and `xcrun simctl`, and its `isBooted` decides
 * whether the main boots it: both are read from the main's own list, never
 * from the renderer's copy.
 */

import type { MobileDevice, MobilePlan, MobilePlatform } from "../shared/types/mobile";

const PLATFORMS: readonly MobilePlatform[] = ["android", "ios"];

let known: MobileDevice[] = [];

export function isMobilePlatform(value: unknown): value is MobilePlatform {
	return PLATFORMS.includes(value as MobilePlatform);
}

/** The platforms of a request that the main knows, or none asked. */
export function mobilePlatforms(value: unknown): MobilePlatform[] | undefined {
	return Array.isArray(value) ? value.filter(isMobilePlatform) : undefined;
}

/**
 * Keep the devices of a detection or a device list. A list made for some
 * platforms replaces the devices of those platforms only.
 */
export function rememberDevices(plan: MobilePlan, asked?: MobilePlatform[]): void {
	if (!plan.success || !Array.isArray(plan.devices)) return;
	const replaced = asked?.length ? asked : PLATFORMS;
	known = [
		...known.filter((device) => !replaced.includes(device.platform)),
		...plan.devices.filter((device) => replaced.includes(device.platform)),
	];
}

/** The main's copy of the device the renderer names, or null. */
export function knownDevice(platform: unknown, device: unknown): MobileDevice | null {
	if (!isMobilePlatform(platform) || !device || typeof device !== "object") return null;
	const id = (device as { id?: unknown }).id;
	if (typeof id !== "string") return null;
	return known.find((entry) => entry.platform === platform && entry.id === id) ?? null;
}

/** Forget every device (tests). */
export function forgetDevices(): void {
	known = [];
}
