// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

export type VideoObjectFit = 'cover' | 'contain';

export type Size = {
    width: number;
    height: number;
};

// The smallest share of the frame that may stay visible when filling the tile. Low enough
// that a landscape camera fills nearly any tile, even a square one (about 56%), while a
// portrait phone in a landscape tile (about 32%) still shows its whole frame.
const MIN_VISIBLE_FRACTION = 0.5;

const isMeasured = (size: Size | null): size is Size => Boolean(size && size.width > 0 && size.height > 0);

// Decides whether a video fills its tile (cover, cropping the edges) or shows the
// whole frame with bars (contain). Filling is preferred, but not when it would crop
// away too much of the picture, such as a portrait phone in a landscape tile.
export function getVideoObjectFit(video: Size | null, tile: Size | null): VideoObjectFit {
    if (!isMeasured(video) || !isMeasured(tile)) {
        return 'contain';
    }

    const videoAspect = video.width / video.height;
    const tileAspect = tile.width / tile.height;
    const visible = Math.min(videoAspect, tileAspect) / Math.max(videoAspect, tileAspect);

    return visible >= MIN_VISIBLE_FRACTION ? 'cover' : 'contain';
}
