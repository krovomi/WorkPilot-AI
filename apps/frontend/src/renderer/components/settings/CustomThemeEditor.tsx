import { Check, Download, Palette, Plus, Trash2, Upload } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings, CustomTheme } from "../../../shared/types";
import { hasValidColors } from "../../lib/custom-theme";
import { cn } from "../../lib/utils";
import { useSettingsStore } from "../../stores/settings-store";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Separator } from "../ui/separator";

interface CustomThemeEditorProps {
	settings: AppSettings;
	onSettingsChange: (settings: AppSettings) => void;
}

const DEFAULT_CUSTOM_COLORS = {
	bg: "#F0F4F8",
	accent: "#3B82F6",
	darkBg: "#0F172A",
	darkAccent: "#60A5FA",
};

/**
 * Custom theme editor with color pickers, import/export, and per-project theme binding.
 * Feature 9.1 — Mode sombre/clair automatique + thème custom.
 */
export function CustomThemeEditor({
	settings,
	onSettingsChange,
}: CustomThemeEditorProps) {
	const { t } = useTranslation();
	const updateStoreSettings = useSettingsStore((state) => state.updateSettings);
	const [isCreating, setIsCreating] = useState(false);
	const [editName, setEditName] = useState("");
	const [editDescription, setEditDescription] = useState("");
	const [editColors, setEditColors] = useState({ ...DEFAULT_CUSTOM_COLORS });
	const [importError, setImportError] = useState<string | null>(null);

	const customThemes: CustomTheme[] = settings.customThemes ?? [];

	const saveSettings = useCallback(
		(update: Partial<AppSettings>) => {
			onSettingsChange({ ...settings, ...update });
			// Applied at once (App.tsx applies the theme from the store)
			updateStoreSettings(update);
		},
		[settings, onSettingsChange, updateStoreSettings],
	);

	const canCreate = editName.trim() !== "" && hasValidColors(editColors);

	const handleCreate = () => {
		const newTheme: CustomTheme = {
			id: `custom-${Date.now()}`,
			name: editName.trim(),
			description: editDescription.trim(),
			author: "User",
			colors: { ...editColors },
			createdAt: new Date().toISOString(),
		};

		saveSettings({ customThemes: [...customThemes, newTheme] });
		setIsCreating(false);
		setEditName("");
		setEditDescription("");
		setEditColors({ ...DEFAULT_CUSTOM_COLORS });
	};

	const handleDelete = (themeId: string) => {
		saveSettings({
			customThemes: customThemes.filter((t) => t.id !== themeId),
			// The theme in use goes back to the built-in one
			...(settings.customThemeId === themeId ? { customThemeId: null } : {}),
		});
	};

	const handleExport = (theme: CustomTheme) => {
		const exportData = {
			...theme,
			_exportVersion: "1.0",
			_exportedAt: new Date().toISOString(),
		};
		const blob = new Blob([JSON.stringify(exportData, null, 2)], {
			type: "application/json",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `theme-${theme.name.toLowerCase().replace(/\s+/g, "-")}.json`;
		a.click();
		URL.revokeObjectURL(url);
	};

	const handleImport = () => {
		setImportError(null);
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".json";
		input.onchange = async (e) => {
			const file = (e.target as HTMLInputElement).files?.[0];
			if (!file) return;

			try {
				const text = await file.text();
				const data = JSON.parse(text);

				// A shared file is data: a name and four #rrggbb colours, nothing else is kept
				if (typeof data?.name !== "string" || !data.name.trim() || !hasValidColors(data.colors)) {
					setImportError(t("settings:customThemes.invalidFile"));
					return;
				}

				const imported: CustomTheme = {
					id: `imported-${Date.now()}`,
					name: data.name.trim(),
					description: typeof data.description === "string" ? data.description : "",
					author: typeof data.author === "string" ? data.author : "Imported",
					colors: {
						bg: data.colors.bg,
						accent: data.colors.accent,
						darkBg: data.colors.darkBg,
						darkAccent: data.colors.darkAccent,
					},
					createdAt: new Date().toISOString(),
				};

				saveSettings({ customThemes: [...customThemes, imported] });
			} catch {
				setImportError(t("settings:customThemes.parseFailed"));
			}
		};
		input.click();
	};

	const handleSelectCustomTheme = (themeId: string) => {
		saveSettings({ customThemeId: themeId });
	};

	const isDark =
		settings.theme === "dark" ||
		(settings.theme === "system" &&
			window.matchMedia("(prefers-color-scheme: dark)").matches);

	return (
		<div className="space-y-6">
			<Separator />

			{/* Custom Themes Section */}
			<div className="space-y-3">
				<div className="flex items-center justify-between">
					<div>
						<Label className="text-sm font-medium text-foreground">
							{t("settings:customThemes.title")}
						</Label>
						<p className="text-sm text-muted-foreground">
							{t("settings:customThemes.description")}
						</p>
					</div>
					<div className="flex gap-2">
						<Button
							size="sm"
							variant="outline"
							onClick={handleImport}
							className="gap-1.5"
						>
							<Upload className="h-3.5 w-3.5" />
							{t("settings:customThemes.import")}
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => setIsCreating(!isCreating)}
							className="gap-1.5"
						>
							<Plus className="h-3.5 w-3.5" />
							{t("settings:customThemes.newTheme")}
						</Button>
					</div>
				</div>

				{importError && (
					<div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
						<p className="text-xs text-destructive">{importError}</p>
					</div>
				)}

				{/* Theme Creator */}
				{isCreating && (
					<div className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-4">
						<div className="grid grid-cols-2 gap-3">
							<div className="space-y-1.5">
								<Label className="text-xs">{t("settings:customThemes.themeName")}</Label>
								<Input
									value={editName}
									onChange={(e) => setEditName(e.target.value)}
									placeholder={t("settings:customThemes.themeNamePlaceholder")}
									className="h-8 text-sm"
								/>
							</div>
							<div className="space-y-1.5">
								<Label className="text-xs">{t("settings:customThemes.descriptionLabel")}</Label>
								<Input
									value={editDescription}
									onChange={(e) => setEditDescription(e.target.value)}
									placeholder={t("settings:customThemes.descriptionPlaceholder")}
									className="h-8 text-sm"
								/>
							</div>
						</div>

						{/* Color Pickers */}
						<div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
							{(
								Object.keys(DEFAULT_CUSTOM_COLORS) as Array<
									keyof typeof DEFAULT_CUSTOM_COLORS
								>
							).map((key) => (
								<div key={key} className="space-y-1.5">
									<Label className="text-xs">{t(`settings:customThemes.colors.${key}`)}</Label>
									<div className="flex items-center gap-2">
										<input
											type="color"
											value={editColors[key]}
											onChange={(e) =>
												setEditColors((prev) => ({
													...prev,
													[key]: e.target.value,
												}))
											}
											className="h-8 w-8 rounded border cursor-pointer"
										/>
										<Input
											value={editColors[key]}
											onChange={(e) =>
												setEditColors((prev) => ({
													...prev,
													[key]: e.target.value,
												}))
											}
											className="h-8 text-xs font-mono flex-1"
										/>
									</div>
								</div>
							))}
						</div>

						{/* Preview */}
						<div className="flex gap-2 items-center">
							<span className="text-xs text-muted-foreground">{t("settings:customThemes.preview")}</span>
							<div className="flex -space-x-1">
								<div
									className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
									style={{ backgroundColor: editColors.bg }}
								/>
								<div
									className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
									style={{ backgroundColor: editColors.accent }}
								/>
								<div
									className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
									style={{ backgroundColor: editColors.darkBg }}
								/>
								<div
									className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
									style={{ backgroundColor: editColors.darkAccent }}
								/>
							</div>
						</div>

						<div className="flex gap-2 justify-end">
							<Button
								size="sm"
								variant="ghost"
								onClick={() => setIsCreating(false)}
							>
								{t("common:buttons.cancel")}
							</Button>
							<Button
								size="sm"
								onClick={handleCreate}
								disabled={!canCreate}
							>
								{t("settings:customThemes.create")}
							</Button>
						</div>
					</div>
				)}

				{/* Custom Theme Cards */}
				{customThemes.length > 0 && (
					<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
						{customThemes.map((theme) => {
							const isSelected = settings.customThemeId === theme.id;
							const bgColor = isDark ? theme.colors.darkBg : theme.colors.bg;
							const accentColor = isDark
								? theme.colors.darkAccent
								: theme.colors.accent;

							return (
								<div
									key={theme.id}
									className={cn(
										"relative flex flex-col p-4 rounded-lg border-2 text-left transition-all",
										"hover:shadow-md",
										isSelected
											? "border-primary bg-primary/5 shadow-sm"
											: "border-border hover:border-primary/50 hover:bg-accent/30",
									)}
								>
									{/* Selection indicator */}
									{isSelected && (
										<div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-primary flex items-center justify-center">
											<Check className="w-3 h-3 text-primary-foreground" />
										</div>
									)}

									{/* Clickable area for selection */}
									<button
										type="button"
										onClick={() => handleSelectCustomTheme(theme.id)}
										className="text-left flex-1"
									>
										{/* Preview swatches */}
										<div className="flex items-center gap-2 mb-3">
											<div className="flex -space-x-1.5">
												<div
													className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
													style={{ backgroundColor: bgColor }}
												/>
												<div
													className="w-6 h-6 rounded-full border-2 border-background shadow-sm"
													style={{ backgroundColor: accentColor }}
												/>
											</div>
											<Palette className="h-3.5 w-3.5 text-muted-foreground ml-1" />
										</div>

										<div className="space-y-1">
											<p className="font-medium text-sm text-foreground">
												{theme.name}
											</p>
											{theme.description && (
												<p className="text-xs text-muted-foreground line-clamp-2">
													{theme.description}
												</p>
											)}
										</div>
									</button>

									{/* Actions */}
									<div className="flex gap-1 mt-3 pt-2 border-t border-border/50">
										<Button
											size="sm"
											variant="ghost"
											className="h-7 px-2 text-xs gap-1"
											onClick={() => handleExport(theme)}
										>
											<Download className="h-3 w-3" />
											{t("settings:customThemes.export")}
										</Button>
										<Button
											size="sm"
											variant="ghost"
											className="h-7 px-2 text-xs gap-1 text-destructive hover:text-destructive"
											onClick={() => handleDelete(theme.id)}
										>
											<Trash2 className="h-3 w-3" />
											{t("common:buttons.delete")}
										</Button>
									</div>
								</div>
							);
						})}
					</div>
				)}

				{customThemes.length === 0 && !isCreating && (
					<div className="rounded-lg border border-dashed border-border p-6 text-center">
						<Palette className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
						<p className="text-sm text-muted-foreground">
							{t("settings:customThemes.empty")}
						</p>
						<p className="text-xs text-muted-foreground mt-1">
							{t("settings:customThemes.emptyHint")}
						</p>
					</div>
				)}
			</div>
		</div>
	);
}
