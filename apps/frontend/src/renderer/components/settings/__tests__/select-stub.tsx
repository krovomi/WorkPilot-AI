/**
 * A stand-in for `components/ui/select` in jsdom: Radix Select needs pointer
 * capture and layout that jsdom lacks. Each `Select` renders a `fieldset`
 * carrying its value; each option is a button that picks it.
 *
 * Use with `vi.mock("<path>/ui/select", () => import("<path>/select-stub"))`.
 */
import { createContext, type ReactNode, useContext } from "react";

const Choose = createContext<(value: string) => void>(() => undefined);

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
	return (
		<Choose.Provider value={onValueChange ?? (() => undefined)}>
			<fieldset data-select="" data-value={value ?? ""} disabled={disabled}>
				{children}
			</fieldset>
		</Choose.Provider>
	);
}

export function SelectTrigger({
	children,
	id,
}: {
	children?: ReactNode;
	id?: string;
}) {
	return <span data-trigger={id ?? ""}>{children}</span>;
}

export function SelectValue({ placeholder }: { placeholder?: ReactNode }) {
	return <span data-placeholder="">{placeholder}</span>;
}

export function SelectContent({ children }: { children?: ReactNode }) {
	return <>{children}</>;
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
}: {
	value: string;
	disabled?: boolean;
	children?: ReactNode;
}) {
	const choose = useContext(Choose);
	return (
		<button
			type="button"
			data-option={value}
			disabled={disabled}
			onClick={() => choose(value)}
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
	const option = select.querySelector<HTMLButtonElement>(
		`button[data-option="${value}"]`,
	);
	if (!option) throw new Error(`no option ${value}`);
	option.click();
}
