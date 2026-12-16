// Web UI fonts. Kept apart from lib/fonts.ts, which the renderers (and so
// instrumentation.ts) import: Next 16.4+ rejects next/font in that graph.
import { Geist_Mono as FontMono, Geist as FontSans } from "next/font/google";
import localFont from "next/font/local";

// System fonts configuration
export const fontSans = FontSans({
	subsets: ["latin"],
	variable: "--font-sans",
	display: "swap",
	preload: true,
	adjustFontFallback: true, // Automatically handles fallback fonts
});

export const fontMono = FontMono({
	subsets: ["latin"],
	variable: "--font-mono",
	display: "swap",
	preload: true,
	adjustFontFallback: true,
});

// Display fonts configuration
export const blockKie = localFont({
	src: "../public/fonts/BlockKie.ttf",
	variable: "--font-blockkie",
	preload: true,
	display: "block", // Block rendering until font is loaded for consistent display
	weight: "400",
	style: "normal",
});

// UI fonts configuration
export const geneva9 = localFont({
	src: "../public/fonts/geneva-9.ttf",
	variable: "--font-geneva9",
	preload: true,
	display: "swap", // Use fallback while loading
	weight: "400",
	style: "normal",
});

export const inter = localFont({
	src: "../public/fonts/Inter_18pt-Regular.ttf",
	variable: "--font-inter",
	preload: true,
	display: "swap",
	weight: "400",
	style: "normal",
});

// Font variables organized by purpose
export const fonts = {
	sans: fontSans,
	mono: fontMono,
	blockKie: blockKie,
	geneva9: geneva9,
	inter: inter,
} as const;

// Helper to get all font variables
export const getAllFontVariables = () =>
	Object.values(fonts)
		.map((font) => font.variable)
		.join(" ");
