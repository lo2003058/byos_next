import fs from "fs";
import path from "path";
import { cache } from "react";

const fontPaths = {
	blockKie: path.join(process.cwd(), "public", "fonts", "BlockKie.ttf"),
	geneva9: path.join(process.cwd(), "public", "fonts", "geneva-9.ttf"),
	inter: path.join(process.cwd(), "public", "fonts", "Inter_18pt-Regular.ttf"),
	// Real bold cut: synthesized bold from the regular file blurs on 1-bit screens.
	interBold: path.join(process.cwd(), "public", "fonts", "Inter-Bold.ttf"),
	// Noto Emoji (OFL), cut down to a few glyphs. Monochrome, so it suits e-paper.
	notoEmoji: path.join(
		process.cwd(),
		"public",
		"fonts",
		"NotoEmoji-subset.ttf",
	),
};

export const loadFont = cache(() => {
	try {
		return Object.entries(fontPaths).reduce(
			(acc, [fontName, fontPath]) => {
				acc[fontName] = Buffer.from(fs.readFileSync(fontPath));
				return acc;
			},
			{} as Record<string, Buffer>,
		);
	} catch (error) {
		console.error("Error loading fonts:", error);
		return null;
	}
});

/**
 * Returns an array of Takumi-compatible font objects
 * @param fonts Object containing font buffers from loadFont()
 * @returns Array of font configurations for Takumi
 */
export const getTakumiFonts = () => {
	const fonts = loadFont();
	if (!fonts) return [];
	const weight = 400 as const;
	const style = "normal" as const;

	const takumiFonts = Object.entries(fonts).map(([fontName, fontBuffer]) => {
		let data: ArrayBuffer;
		if (fontBuffer instanceof ArrayBuffer) {
			data = fontBuffer;
		}
		data = Uint8Array.from(fontBuffer).buffer;

		return {
			name: fontName,
			data: data,
			weight: weight,
			style: style,
		};
	});

	return takumiFonts;
};

export const extractFontFamily = (className?: string): string | undefined => {
	const defaultFont = "blockkie";
	if (!className) return defaultFont;

	const fontClass = className.split(" ").find((cls) => cls.startsWith("font-"));
	return fontClass?.replace("font-", "") || defaultFont;
};
