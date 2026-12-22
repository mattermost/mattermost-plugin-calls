// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {animate, MotionValue} from 'motion/react';

import {prefersReducedMotion, Size} from './self_view/self_view_position';
import type {ShareFilmstrip, StageArrangement, StagePerson} from './stage_layout';

export type StageRect = {
    x: number;
    y: number;
    width: number;
    height: number;
};

export type FilmstripPager<T extends string = StagePerson> = {
    prev: StageRect;
    next: StageRect;
    page: number;
    pageCount: number;
    onPage: T[];
};

export type StripRects<T extends string> = {
    tiles: Record<T, StageRect>;
    main: StageRect;
    pager: FilmstripPager<T> | null;
};

export type StageRects = {
    other: StageRect;
    self: StageRect | null;
    share: StageRect | null;
    pager: FilmstripPager | null;
};

export type FilmstripLayout = {
    tile: Size;
    perPage: number;
    pageCount: number;
};

type ShareArrangement = Extract<StageArrangement, {kind: 'share'}>;

export type RectMotionValues = {
    x: MotionValue<number>;
    y: MotionValue<number>;
    width: MotionValue<number>;
    height: MotionValue<number>;
};

// Matches the on-screen move in the Compass motion tokens: moderate, and the standard ease.
export const STAGE_MOVE_TRANSITION = {duration: 0.3, ease: [0.2, 0, 0, 1]} as const;
const STAGE_STILL_TRANSITION = {duration: 0} as const;

const PIP_MIN_WIDTH_PX = 160;
const PIP_MAX_WIDTH_PX = 280;
const PIP_WIDTH_RATIO = 0.22;

const SIDE_PADDING_PX = 8;
const SIDE_GAP_PX = 8;
const SIDE_COLUMN_MIN_PX = 120;
const SIDE_COLUMN_RATIO = 0.25;

export const GRID_PADDING_PX = 16;
export const GRID_GAP_PX = 8;

export const SHARE_PADDING_PX = 8;
const SHARE_GAP_PX = 8;
const SHARE_FILM_WIDTH_PX = 200;
const SHARE_GRID_FILM_WIDTH_PX = 360;
const SHARE_TOP_MAX_HEIGHT_RATIO = 0.35;

// On a very short stage the minimum tile width gives way, so the share keeps at least half the height.
const SHARE_TOP_MIN_WIDTH_MAX_HEIGHT_RATIO = 0.5;

const SHARE_SIDE_MAX_WIDTH_RATIO = 0.3;
const SHARE_GRID_MAX_WIDTH_RATIO = 0.38;
const SHARE_FILM_MIN_WIDTH_PX = 160;
const SHARE_GRID_FILM_MIN_WIDTH_PX = 200;
export const FILMSTRIP_PAGER_PX = 32;
export const PAGER_ROOM_PX = 2 * (FILMSTRIP_PAGER_PX + SHARE_GAP_PX);

export const TILE_ASPECT = 16 / 9;

export const stageMoveTransition = () => (prefersReducedMotion() ? STAGE_STILL_TRANSITION : STAGE_MOVE_TRANSITION);

export function pipSelfSize(stage: Size): Size {
    const width = Math.min(PIP_MAX_WIDTH_PX, Math.max(PIP_MIN_WIDTH_PX, Math.round(stage.width * PIP_WIDTH_RATIO)));
    return {width, height: Math.round(width / TILE_ASPECT)};
}

export function arrangementKey(arrangement: StageArrangement): string {
    switch (arrangement.kind) {
    case 'pip':
        return 'pip';
    case 'side':
        return 'side';
    case 'grid':
        return 'grid';
    case 'share':
        return `share:${arrangement.filmstrip}:${arrangement.largeTiles ? 'large' : 'small'}`;
    default: {
        const unknown: never = arrangement;
        return unknown;
    }
    }
}

const pagesFor = (count: number, length: number, tileLength: number): Omit<FilmstripLayout, 'tile'> => {
    const step = tileLength + SHARE_GAP_PX;
    if ((count * step) - SHARE_GAP_PX <= length) {
        return {perPage: count, pageCount: 1};
    }
    const room = (length - PAGER_ROOM_PX) + SHARE_GAP_PX;
    const perPage = Math.max(1, Math.min(count, Math.floor(room / step)));
    return {perPage, pageCount: Math.ceil(count / perPage)};
};

// Rounding down keeps tiles that just fit from tipping the strip into paging.
const tileOfWidth = (width: number): Size => {
    const floored = Math.floor(width);
    return {width: floored, height: Math.round(floored / TILE_ASPECT)};
};

// Filmstrip tiles keep a minimum width; when they don't all fit, the strip pages instead of shrinking them.
export function filmstripLayout(stage: Size, arrangement: ShareArrangement, count: number): FilmstripLayout {
    const innerW = Math.max(0, stage.width - (SHARE_PADDING_PX * 2));
    const innerH = Math.max(0, stage.height - (SHARE_PADDING_PX * 2));
    const gaps = SHARE_GAP_PX * (count - 1);

    if (arrangement.filmstrip === 'top') {
        const preferred = Math.min(SHARE_FILM_WIDTH_PX, innerH * SHARE_TOP_MAX_HEIGHT_RATIO * TILE_ASPECT);
        let width = Math.min(preferred, (innerW - gaps) / count);
        if (width < SHARE_FILM_MIN_WIDTH_PX) {
            const heightCap = innerH * SHARE_TOP_MIN_WIDTH_MAX_HEIGHT_RATIO * TILE_ASPECT;
            width = Math.min(Math.max(SHARE_FILM_MIN_WIDTH_PX, preferred), innerW, heightCap);
        }
        let tile = tileOfWidth(width);
        let pages = pagesFor(count, innerW, tile.width);
        if (pages.pageCount > 1 && tile.width > innerW - PAGER_ROOM_PX) {
            tile = tileOfWidth(Math.max(0, innerW - PAGER_ROOM_PX));
            pages = pagesFor(count, innerW, tile.width);
        }
        return {tile, ...pages};
    }

    const large = arrangement.largeTiles;
    const minWidth = large ? SHARE_GRID_FILM_MIN_WIDTH_PX : SHARE_FILM_MIN_WIDTH_PX;
    const preferred = Math.min(
        large ? SHARE_GRID_FILM_WIDTH_PX : SHARE_FILM_WIDTH_PX,
        innerW * (large ? SHARE_GRID_MAX_WIDTH_RATIO : SHARE_SIDE_MAX_WIDTH_RATIO),
    );
    let width = Math.min(preferred, ((innerH - gaps) / count) * TILE_ASPECT);
    if (width < minWidth) {
        width = Math.min(Math.max(minWidth, preferred), innerW / 2);
    }
    let tile = tileOfWidth(width);
    let pages = pagesFor(count, innerH, tile.height);
    if (pages.pageCount > 1 && tile.height > innerH - PAGER_ROOM_PX) {
        tile = tileOfWidth(Math.max(0, innerH - PAGER_ROOM_PX) * TILE_ASPECT);
        pages = pagesFor(count, innerH, tile.height);
    }
    return {tile, ...pages};
}

// A strip of tiles, on top or at the side, beside a main area that takes the rest of the stage.
// The ids arrive in display order; when they don't all fit, the strip pages.
export function stripRects<T extends string>(stage: Size, strip: ShareFilmstrip, largeTiles: boolean, ids: T[], page: number): StripRects<T> {
    const innerW = Math.max(0, stage.width - (SHARE_PADDING_PX * 2));
    const innerH = Math.max(0, stage.height - (SHARE_PADDING_PX * 2));
    const {tile, perPage, pageCount} = filmstripLayout(stage, {kind: 'share', filmstrip: strip, largeTiles}, ids.length);
    const paged = pageCount > 1;

    const current = Math.min(Math.max(0, page), pageCount - 1);
    const first = current * perPage;
    const onPage = ids.slice(first, first + perPage);
    const top = strip === 'top';
    const step = (top ? tile.width : tile.height) + SHARE_GAP_PX;
    const groupLength = (onPage.length * step) - SHARE_GAP_PX;
    const groupStart = Math.round(((top ? stage.width : stage.height) - groupLength) / 2);
    const along = (index: number) => groupStart + ((index - first) * step);
    const pagerBefore = groupStart - FILMSTRIP_PAGER_PX - SHARE_GAP_PX;
    const pagerAfter = groupStart + groupLength + SHARE_GAP_PX;
    const pagerBox = {width: FILMSTRIP_PAGER_PX, height: FILMSTRIP_PAGER_PX};

    let rectAt: (index: number) => StageRect;
    let prev: StageRect;
    let next: StageRect;
    let main: StageRect;
    if (top) {
        const pagerY = SHARE_PADDING_PX + Math.round((tile.height - FILMSTRIP_PAGER_PX) / 2);
        const mainY = SHARE_PADDING_PX + tile.height + SHARE_GAP_PX;
        rectAt = (index) => ({x: along(index), y: SHARE_PADDING_PX, ...tile});
        prev = {x: pagerBefore, y: pagerY, ...pagerBox};
        next = {x: pagerAfter, y: pagerY, ...pagerBox};
        main = {x: SHARE_PADDING_PX, y: mainY, width: innerW, height: Math.max(0, stage.height - SHARE_PADDING_PX - mainY)};
    } else {
        const mainW = Math.max(0, innerW - SHARE_GAP_PX - tile.width);
        const colX = SHARE_PADDING_PX + mainW + SHARE_GAP_PX;
        const pagerX = colX + Math.round((tile.width - FILMSTRIP_PAGER_PX) / 2);
        rectAt = (index) => ({x: colX, y: along(index), ...tile});
        prev = {x: pagerX, y: pagerBefore, ...pagerBox};
        next = {x: pagerX, y: pagerAfter, ...pagerBox};
        main = {x: SHARE_PADDING_PX, y: SHARE_PADDING_PX, width: mainW, height: innerH};
    }

    const tiles = {} as Record<T, StageRect>;
    ids.forEach((id, index) => {
        tiles[id] = rectAt(index);
    });

    return {
        tiles,
        main,
        pager: paged ? {prev, next, page: current, pageCount, onPage} : null,
    };
}

function shareRects(stage: Size, arrangement: ShareArrangement, hasOther: boolean, page: number): StageRects {
    const order: StagePerson[] = hasOther ? ['other', 'self'] : ['self'];
    if (filmstripLayout(stage, arrangement, order.length).pageCount > 1) {
        // You are always on the first page.
        order.reverse();
    }

    const {tiles, main, pager} = stripRects(stage, arrangement.filmstrip, arrangement.largeTiles, order, page);
    return {
        other: hasOther ? tiles.other : tiles.self,
        self: tiles.self,
        share: main,
        pager,
    };
}

export function stageRects(stage: Size, arrangement: StageArrangement, hasOther = true, page = 0): StageRects {
    switch (arrangement.kind) {
    case 'pip':
        return {
            other: {x: 0, y: 0, width: stage.width, height: stage.height},
            self: null,
            share: null,
            pager: null,
        };
    case 'side': {
        const innerW = Math.max(0, stage.width - (SIDE_PADDING_PX * 2));
        const innerH = Math.max(0, stage.height - (SIDE_PADDING_PX * 2));
        const columnW = Math.min(
            Math.max(SIDE_COLUMN_MIN_PX, Math.round(innerW * SIDE_COLUMN_RATIO)),
            Math.max(0, innerW - SIDE_GAP_PX),
        );
        const featuredW = Math.max(0, innerW - SIDE_GAP_PX - columnW);
        const columnH = Math.min(innerH, Math.round(columnW / TILE_ASPECT));
        return {
            other: {
                x: SIDE_PADDING_PX,
                y: SIDE_PADDING_PX,
                width: featuredW,
                height: innerH,
            },
            self: {
                x: SIDE_PADDING_PX + featuredW + SIDE_GAP_PX,
                y: Math.round((stage.height - columnH) / 2),
                width: columnW,
                height: columnH,
            },
            share: null,
            pager: null,
        };
    }
    case 'grid': {
        const innerW = Math.max(0, stage.width - (GRID_PADDING_PX * 2));
        const innerH = Math.max(0, stage.height - (GRID_PADDING_PX * 2));
        const cellW = Math.max(0, (innerW - GRID_GAP_PX) / 2);
        const tileW = Math.min(cellW, innerH * TILE_ASPECT);
        const tileH = tileW / TILE_ASPECT;
        const totalW = (tileW * 2) + GRID_GAP_PX;
        const startX = (stage.width - totalW) / 2;
        const startY = (stage.height - tileH) / 2;
        return {
            other: {x: startX, y: startY, width: tileW, height: tileH},
            self: {x: startX + tileW + GRID_GAP_PX, y: startY, width: tileW, height: tileH},
            share: null,
            pager: null,
        };
    }
    case 'share':
        return shareRects(stage, arrangement, hasOther, page);
    default: {
        const unknown: never = arrangement;
        return unknown;
    }
    }
}

export function moveRectValues(values: RectMotionValues, rect: StageRect, shouldAnimate: boolean) {
    if (!shouldAnimate || prefersReducedMotion()) {
        values.x.jump(rect.x);
        values.y.jump(rect.y);
        values.width.jump(rect.width);
        values.height.jump(rect.height);
        return;
    }

    animate(values.x, rect.x, STAGE_MOVE_TRANSITION);
    animate(values.y, rect.y, STAGE_MOVE_TRANSITION);
    animate(values.width, rect.width, STAGE_MOVE_TRANSITION);
    animate(values.height, rect.height, STAGE_MOVE_TRANSITION);
}
