import type { NextRequest } from "next/server";
import sharp, { type OverlayOptions } from "sharp";
import { getCurrentUserId } from "@/lib/auth/get-user";
import {
	withDeviceApiKey,
	withExplicitUserScope,
} from "@/lib/database/scoped-db";
import { checkDbConnection } from "@/lib/database/utils";
import { resolveDeviceProfileForRequest } from "@/lib/device/device-profile-request";
import {
	canDeviceRenderMixup,
	type PlaylistHasScreen,
} from "@/lib/device/mixup-access";
import { noStoreImageResponse } from "@/lib/device/no-store-response";
import { parseRequestHeaders } from "@/lib/device/request-headers";
import { composeWithFooter } from "@/lib/footer/compose";
import { renderFooterPng } from "@/lib/footer/render-footer";
import { resolveDeviceRenderContext } from "@/lib/footer/resolve";
import { getLayoutById, type LayoutSlot } from "@/lib/mixup/constants";
import {
	DEFAULT_IMAGE_HEIGHT,
	DEFAULT_IMAGE_WIDTH,
} from "@/lib/recipes/constants";
import { logger } from "@/lib/recipes/logger";
import { renderRecipeToImage } from "@/lib/recipes/recipe-renderer";
import { renderDeviceImage } from "@/lib/render/device-image";
import { stripImageExtension } from "@/lib/render/device-image-url";
import { renderErrorImage } from "@/lib/render/error-image";
import { parseImageRequest } from "@/lib/render/image-request";
import type { DeviceProfile } from "@/lib/trmnl/device-profile";

const playlistHasScreen: PlaylistHasScreen = async (
	userId,
	playlistId,
	screenId,
) => {
	const item = await withExplicitUserScope(userId, (scopedDb) =>
		scopedDb
			.selectFrom("playlist_items")
			.select("id")
			.where("playlist_id", "=", playlistId)
			.where("screen_id", "=", screenId)
			.executeTakeFirst(),
	);
	return Boolean(item);
};

export async function GET(
	req: NextRequest,
	{ params }: { params: Promise<{ id: string }> },
) {
	const headers = parseRequestHeaders(req);
	try {
		const { id } = await params;
		const mixupId = stripImageExtension(id);

		const { searchParams } = new URL(req.url);
		const imageRequest = parseImageRequest(searchParams, {
			width: DEFAULT_IMAGE_WIDTH,
			height: DEFAULT_IMAGE_HEIGHT,
		});
		if (imageRequest instanceof Response) return imageRequest;
		const accessToken =
			searchParams.get("access_token") ?? req.headers.get("Access-Token");
		const profileHeaders = { ...headers, apiKey: accessToken };
		const width = imageRequest.width ?? DEFAULT_IMAGE_WIDTH;
		const height = imageRequest.height ?? DEFAULT_IMAGE_HEIGHT;
		const cookieHeader = req.headers.get("cookie");

		const { ready } = await checkDbConnection();
		if (!ready) {
			logger.error("Database not available for mixup rendering");
			const image = await renderErrorImage({
				message: "Database not available",
				width,
				height,
			});
			return noStoreImageResponse(image, 503);
		}

		// Two auth paths:
		//  1. Device callback — `access_token` query param or `Access-Token` header
		//     matches a device whose `mixup_id` is this one, or whose playlist has
		//     this mixup as an item.
		//  2. Browser/admin — signed-in user owns the mixup. Used by the UI
		//     (mixup-list, device-view, device-edit-form) which can't add an
		//     access_token to <img> srcs.
		let userId: string | null = null;

		if (accessToken) {
			const device = await withDeviceApiKey(accessToken, (scopedDb) =>
				scopedDb
					.selectFrom("devices")
					.select(["user_id", "mixup_id", "playlist_id", "model", "palette_id"])
					.where("api_key", "=", accessToken)
					.executeTakeFirst(),
			);

			if (
				!device?.user_id ||
				!(await canDeviceRenderMixup(device, mixupId, playlistHasScreen))
			) {
				return new Response("Mixup not found", { status: 404 });
			}
			userId = device.user_id;
		} else {
			const sessionUserId = await getCurrentUserId();
			if (!sessionUserId) {
				return new Response("Access token is required", { status: 401 });
			}
			const owned = await withExplicitUserScope(sessionUserId, (scopedDb) =>
				scopedDb
					.selectFrom("mixups")
					.select("id")
					.where("id", "=", mixupId)
					.executeTakeFirst(),
			);
			if (!owned) {
				return new Response("Mixup not found", { status: 404 });
			}
			userId = sessionUserId;
		}

		const profile = await resolveDeviceProfileForRequest(profileHeaders, {
			modelName: imageRequest.modelName,
			paletteId: imageRequest.paletteId,
		});

		// Fetch mixup and its slots (join with recipes to get slug)
		const [mixup, slots] = await withExplicitUserScope(userId, (scopedDb) =>
			Promise.all([
				scopedDb
					.selectFrom("mixups")
					.selectAll()
					.where("id", "=", mixupId)
					.executeTakeFirst(),
				scopedDb
					.selectFrom("mixup_slots")
					.leftJoin("recipes", "recipes.id", "mixup_slots.recipe_id")
					.select([
						"mixup_slots.id",
						"mixup_slots.mixup_id",
						"mixup_slots.slot_id",
						"mixup_slots.recipe_id",
						"mixup_slots.order_index",
						"recipes.slug as resolved_slug",
					])
					.where("mixup_slots.mixup_id", "=", mixupId)
					.orderBy("mixup_slots.order_index", "asc")
					.execute(),
			]),
		);

		if (!mixup) {
			logger.warn(`Mixup not found: ${mixupId}`);
			return new Response("Mixup not found", { status: 404 });
		}

		// The global footer takes a strip off the bottom; slots fill what is left.
		const { footer, timezone } = await resolveDeviceRenderContext(accessToken, {
			width,
			height,
			now: Date.now(),
		});
		const contentHeight = footer ? footer.contentHeight : height;

		const layout = getLayoutById(mixup.layout_id, width, contentHeight);
		if (!layout) {
			logger.warn(`Invalid layout for mixup ${mixupId}: ${mixup.layout_id}`);
			return new Response("Invalid layout", { status: 400 });
		}

		// Build slot assignments map, preferring the normalized recipe_id relation.
		const assignments: Record<string, string | null> = {};
		for (const slot of slots) {
			assignments[slot.slot_id] = slot.resolved_slug ?? null;
		}

		logger.info(
			`Rendering mixup ${mixupId} with layout ${mixup.layout_id} and ${slots.length} slots`,
		);

		const compositedPng = await renderMixupCompositePng(
			layout.slots,
			assignments,
			width,
			contentHeight,
			profile,
			userId,
			cookieHeader || undefined,
			timezone,
		);
		const withFooter = footer
			? await composeWithFooter({
					content: compositedPng,
					footer: await renderFooterPng(footer.parts, {
						width,
						height: footer.footerHeight,
						deviceHeight: height,
					}),
					width,
					height,
					footerHeight: footer.footerHeight,
				})
			: compositedPng;
		const image = await renderDeviceImage({ png: withFooter, profile });

		return noStoreImageResponse(image);
	} catch (error) {
		logger.error("Error generating mixup image:", error);
		const image = await renderErrorImage({
			message:
				error instanceof Error ? error.message : "Error generating image",
		});
		return noStoreImageResponse(image, 500);
	}
}

/**
 * Render a single recipe slot and return the PNG buffer
 */
async function renderSlot(
	slot: LayoutSlot,
	recipeSlug: string,
	profile: DeviceProfile,
	userId: string,
	cookies?: string,
	deviceTimezone?: string | null,
): Promise<Buffer | null> {
	try {
		const renders = await renderRecipeToImage({
			slug: recipeSlug,
			imageWidth: slot.width,
			imageHeight: slot.height,
			deviceProfile: profile,
			userId,
			cookies,
			deviceTimezone,
		});
		return renders.png;
	} catch (error) {
		logger.error(
			`Error rendering slot ${slot.id} with recipe ${recipeSlug}:`,
			error,
		);
		return null;
	}
}

/**
 * Render all slots and composite them into a final PNG
 */
async function renderMixupCompositePng(
	slots: LayoutSlot[],
	assignments: Record<string, string | null>,
	width: number,
	height: number,
	profile: DeviceProfile,
	userId: string,
	cookies?: string,
	deviceTimezone?: string | null,
): Promise<Buffer> {
	// Render all slots in parallel
	const slotRenders = await Promise.all(
		slots.map(async (slot) => {
			const recipeSlug = assignments[slot.id];
			if (!recipeSlug) {
				return { slot, buffer: null };
			}

			const buffer = await renderSlot(
				slot,
				recipeSlug,
				profile,
				userId,
				cookies,
				deviceTimezone,
			);
			return { slot, buffer };
		}),
	);

	// Build composite overlays
	const overlays: OverlayOptions[] = [];

	for (const { slot, buffer } of slotRenders) {
		if (!buffer) continue;

		try {
			// Resize the rendered slot to fit its position on the canvas
			const resizedSlot = await sharp(buffer)
				.resize(slot.width, slot.height, { fit: "cover" })
				.toBuffer();

			overlays.push({
				input: resizedSlot,
				left: slot.x,
				top: slot.y,
			});
		} catch (error) {
			logger.error(`Error resizing slot ${slot.id}:`, error);
		}
	}

	// Create the base canvas and composite all overlays
	const compositedPng = await sharp({
		create: {
			width,
			height,
			channels: 3,
			background: { r: 255, g: 255, b: 255 },
		},
	})
		.composite(overlays)
		.png()
		.toBuffer();

	return compositedPng;
}
