/**
 * @vitest-environment jsdom
 *
 * An account whose token can no longer be refreshed gets one red toast until
 * it recovers (not one per polling cycle), whichever provider it belongs to,
 * named by account when one is known; the toast's action opens Settings →
 * Accounts on that provider's sign-in. An account revoked at launch is
 * announced from the first read.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => (options ? `${key}:${JSON.stringify(options)}` : key),
	}),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../use-toast", () => ({ toast }));
const requestProviderReauth = vi.hoisted(() => vi.fn());
vi.mock("@/components/settings/reauth-request", () => ({ requestProviderReauth }));

import { useReauthNotifications } from "../use-reauth-notifications";

let onUsage: (snapshot: Record<string, unknown>) => void;
let onAll: (payload: { allProfiles: Array<Record<string, unknown>> }) => void;
const unsubscribed: string[] = [];

const setApi = (initial: Promise<unknown>) => {
	unsubscribed.length = 0;
	vi.stubGlobal("electronAPI", {
		onUsageUpdated: (cb: typeof onUsage) => {
			onUsage = cb;
			return () => unsubscribed.push("usage");
		},
		onAllProfilesUsageUpdated: (cb: typeof onAll) => {
			onAll = cb;
			return () => unsubscribed.push("all");
		},
		requestAllProfilesUsage: () => initial,
	});
};

const description = (call: number) => {
	const node = toast.mock.calls[call][0].description as { props: { children: Array<{ props: { children: string } }> } };
	return node.props.children[1].props.children;
};

beforeEach(() => {
	toast.mockClear();
	requestProviderReauth.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("re-authentication toasts", () => {
	it("announces an account revoked at launch, by its name", async () => {
		setApi(Promise.resolve({ success: true, data: { allProfiles: [{ profileId: "p1", profileName: "Work", needsReauthentication: true }, { profileId: "", needsReauthentication: true }] } }));
		renderHook(() => useReauthNotifications());
		await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
		expect(toast.mock.calls[0][0]).toMatchObject({ variant: "destructive", title: "common:usage.reauthToastTitle" });
		expect(description(0)).toBe('common:usage.reauthToastDescriptionAccount:{"account":"Work","provider":"Anthropic"}');
	});

	it("announces once per account until it recovers, then again", async () => {
		setApi(Promise.reject(new Error("main not ready")));
		const { unmount } = renderHook(() => useReauthNotifications());
		act(() => {
			onUsage({ profileId: "c1", providerName: "openai", needsReauthentication: true });
			onUsage({ profileId: "c1", providerName: "openai", needsReauthentication: true });
		});
		expect(toast).toHaveBeenCalledTimes(1);
		expect(description(0)).toBe('common:usage.reauthToastDescription:{"provider":"OpenAI"}');

		act(() => {
			onUsage({ profileId: "c1", providerName: "openai", needsReauthentication: false });
			onUsage({ profileId: "c1", providerName: "openai", needsReauthentication: true });
			onAll({ allProfiles: [{ profileId: "p2", profileEmail: "a@x.io", needsReauthentication: true }] });
			onAll({ allProfiles: [{ profileId: "p2", needsReauthentication: false }] });
			onUsage({ needsReauthentication: true });
		});
		expect(toast).toHaveBeenCalledTimes(4);
		expect(description(2)).toContain('"account":"a@x.io"');
		unmount();
		expect(unsubscribed.sort()).toEqual(["all", "usage"]);
	});

	it("opens Settings → Accounts on the provider's sign-in", () => {
		setApi(Promise.resolve(null));
		renderHook(() => useReauthNotifications());
		const opened = vi.fn();
		globalThis.addEventListener("open-app-settings", opened);
		act(() => onUsage({ profileId: "w1", providerName: "windsurf", needsReauthentication: true }));
		toast.mock.calls[0][0].action.props.onClick();
		expect(requestProviderReauth).toHaveBeenCalledWith("windsurf");
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("accounts");

		act(() => onUsage({ profileId: "w2", needsReauthentication: true }));
		toast.mock.calls[1][0].action.props.onClick();
		expect(requestProviderReauth).toHaveBeenLastCalledWith("anthropic");
		globalThis.removeEventListener("open-app-settings", opened);
	});

	it("does nothing without the bridge", () => {
		vi.stubGlobal("electronAPI", undefined);
		renderHook(() => useReauthNotifications());
		expect(toast).not.toHaveBeenCalled();
	});
});
