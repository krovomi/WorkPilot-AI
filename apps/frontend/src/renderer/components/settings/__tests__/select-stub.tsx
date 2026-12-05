/**
 * A stand-in for `components/ui/select` in jsdom: Radix Select needs pointer
 * capture and layout that jsdom lacks. Each `Select` renders a `fieldset`
 * carrying its value; each option is a button that picks it.
 *
 * Like Radix, a pick closes the list and gives the focus back to the trigger,
 * unless `onCloseAutoFocus` prevents it.
 *
 * Use with `vi.mock("<path>/ui/select", () => import("<path>/select-stub"))`.
 */
import {
	createContext,
	type KeyboardEventHandler,
	type PointerEventHandler,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";

const Choose = createContext<(value: string) => void>(() => undefined);
const FocusTrigger = createContext<() => void>(() => undefined);

export function Select({
	value,
	onValueChange,
	disabled,
	children,
}: {
	value?: string;
	onValueChange?: (value: string) => void;
	disabled?: boolean;
	children: ReactNode;
}) {
	const root = useRef<HTMLFieldSetElement>(null);
	const focusTrigger = useCallback(() => {
		root.current?.querySelector<HTMLElement>("[data-trigger]")?.focus();
	}, []);
	return (
		<FocusTrigger.Provider value={focusTrigger}>
			<Choose.Provider value={onValueChange ?? (() => undefined)}>
				<fieldset
					ref={root}
					data-select=""
					data-value={value ?? ""}
					disabled={disabled}
				>
					{children}
				</fieldset>
			</Choose.Provider>
		</FocusTrigger.Provider>
	);
}

export function SelectTrigger({
	children,
	id,
}: {
	children?: ReactNode;
	id?: string;
}) {
	return (
		<span data-trigger={id ?? ""} tabIndex={-1}>
			{children}
		</span>
	);
}

export function SelectValue({ placeholder }: { placeholder?: ReactNode }) {
	return <span data-placeholder="">{placeholder}</span>;
}

export function SelectContent({
	children,
	onCloseAutoFocus,
}: {
	children?: ReactNode;
	onCloseAutoFocus?: (event: Event) => void;
}) {
	const choose = useContext(Choose);
	const focusTrigger = useContext(FocusTrigger);
	const onClose = useRef(onCloseAutoFocus);
	onClose.current = onCloseAutoFocus;
	const [closes, setCloses] = useState(0);
	// Runs after the pick has re-rendered the owner, as Radix's own close does.
	useEffect(() => {
		if (closes === 0) return;
		const event = new Event("closeAutoFocus", { cancelable: true });
		onClose.current?.(event);
		if (!event.defaultPrevented) focusTrigger();
	}, [closes, focusTrigger]);
	return (
		<Choose.Provider
			value={(value) => {
				choose(value);
				setCloses((n) => n + 1);
			}}
		>
			{children}
		</Choose.Provider>
	);
}

export function SelectGroup({ children }: { children?: ReactNode }) {
	return <>{children}</>;
}

export function SelectLabel({ children }: { children?: ReactNode }) {
	return <>{children}</>;
}

export function SelectSeparator() {
	return null;
}

export function SelectItem({
	value,
	disabled,
	children,
	onPointerUp,
	onKeyDown,
}: {
	value: string;
	disabled?: boolean;
	children?: ReactNode;
	onPointerUp?: PointerEventHandler<HTMLButtonElement>;
	onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
}) {
	const choose = useContext(Choose);
	return (
		<button
			type="button"
			data-option={value}
			disabled={disabled}
			onClick={() => choose(value)}
			onPointerUp={onPointerUp}
			onKeyDown={onKeyDown}
		>
			{children}
		</button>
	);
}

/** The `fieldset` of every stubbed Select in `container`, in DOM order. */
export function selects(container: ParentNode): HTMLFieldSetElement[] {
	return Array.from(container.querySelectorAll("fieldset[data-select]"));
}

/** Picks `value` in the stubbed Select `select`. */
export function pick(select: Element, value: string): void {
	// Compared by hand: a value may hold characters a CSS selector cannot.
	const option = Array.from(
		select.querySelectorAll<HTMLButtonElement>("button[data-option]"),
	).find((button) => button.dataset.option === value);
	if (!option) throw new Error(`no option ${value}`);
	option.click();
}
