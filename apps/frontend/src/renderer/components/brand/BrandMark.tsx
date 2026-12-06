import { useId } from "react";

/**
 * The WorkPilot mark (« Plan de vol »): a W drawn as four legs, one per step an
 * agent chain takes (plan, code, test, pull request), each brighter than the last.
 *
 * Inside the app it takes the active theme's `--primary`, so it never clashes with
 * a colour theme; the fixed brand colours are for surfaces outside the app (icons,
 * README, installers). Sources and rules: docs/brand.md.
 */

type Point = readonly [number, number];

// 1024 grid of the icon sources (.github/assets/brand/svg).
const LEGS_FULL: readonly Point[] = [
	[224, 312],
	[368, 712],
	[512, 420],
	[656, 712],
	[800, 312],
];
// Simplified drawing for 32 px and less: thicker legs, wider W.
const LEGS_SMALL: readonly Point[] = [
	[206, 296],
	[362, 728],
	[512, 428],
	[662, 728],
	[818, 296],
];

/** Share of --primary in each leg, left to right. */
const LEG_STRENGTH = [45, 65, 85, 100] as const;

export interface BrandMarkProps {
	/** Rendered height in px; the width follows the mark's proportions. */
	size?: number;
	className?: string;
	/** Accessible name; leave empty when a visible label already names the app. */
	label?: string;
}

export function BrandMark({ size = 24, className, label }: BrandMarkProps) {
	const uid = useId().replace(/:/g, "");
	const small = size <= 32;
	const pts = small ? LEGS_SMALL : LEGS_FULL;
	const width = small ? 136 : 96;
	const gap = small ? 30 : 28;
	const viewBox = small ? "138 228 748 568" : "166 254 692 516";
	const [, , vw, vh] = viewBox.split(" ").map(Number);
	const legs = [0, 1, 2, 3].map((i) => ({ from: pts[i], to: pts[i + 1] }));
	return (
		<svg
			viewBox={viewBox}
			width={Math.round((size * vw) / vh)}
			height={size}
			className={className}
			data-testid="brand-mark"
			role={label ? "img" : undefined}
			aria-label={label || undefined}
			aria-hidden={label ? undefined : true}
		>
			{label ? <title>{label}</title> : null}
			<defs>
				{legs.slice(1).map((next, i) => (
					<mask
						key={`gap${next.from[0]}`}
						id={`${uid}-gap${i}`}
						maskUnits="userSpaceOnUse"
						x="0"
						y="0"
						width="1024"
						height="1024"
					>
						<rect width="1024" height="1024" fill="#fff" />
						<path
							d={`M${next.from[0]},${next.from[1]} L${next.to[0]},${next.to[1]}`}
							stroke="#000"
							strokeWidth={width + 2 * gap}
							strokeLinecap="round"
						/>
					</mask>
				))}
			</defs>
			{legs.map((leg, i) => (
				<path
					key={`leg${leg.from[0]}`}
					data-leg={i}
					d={`M${leg.from[0]},${leg.from[1]} L${leg.to[0]},${leg.to[1]}`}
					strokeWidth={width}
					strokeLinecap="round"
					mask={i < 3 ? `url(#${uid}-gap${i})` : undefined}
					style={{
						stroke: `color-mix(in srgb, var(--primary) ${LEG_STRENGTH[i]}%, transparent)`,
					}}
				/>
			))}
		</svg>
	);
}
