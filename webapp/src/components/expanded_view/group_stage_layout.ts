// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Size} from './self_view/self_view_position';
import {CallView, getStageArrangement, ShareFilmstrip} from './stage_layout';
import {
    FILMSTRIP_PAGER_PX,
    FilmstripPager,
    GRID_GAP_PX,
    GRID_PADDING_PX,
    PAGER_ROOM_PX,
    SHARE_PADDING_PX,
    StageRect,
    stripRects,
    TILE_ASPECT,
} from './stage_motion';

export const GRID_PAGE_SIZE = 9;

export type GroupArrangement =
    | {kind: 'focus'; strip: ShareFilmstrip}
    | {kind: 'grid'}
    | {kind: 'share'; strip: ShareFilmstrip; largeTiles: boolean};

export type GroupStageRects = {

    // Only the tiles on the current page, keyed by session ID. The featured person is not among them.
    tiles: Record<string, StageRect>;
    onPage: string[];
    featured: StageRect | null;
    share: StageRect | null;
    pager: FilmstripPager<string> | null;
};

export function getGroupArrangement(view: CallView, sharing: boolean): GroupArrangement {
    const arrangement = getStageArrangement({view, sharing});
    switch (arrangement.kind) {
    case 'share':
        return {kind: 'share', strip: arrangement.filmstrip, largeTiles: arrangement.largeTiles};
    case 'pip':
        return {kind: 'focus', strip: 'top'};
    case 'side':
        return {kind: 'focus', strip: 'side'};
    case 'grid':
        return {kind: 'grid'};
    default: {
        const unknown: never = arrangement;
        return unknown;
    }
    }
}

export function groupArrangementKey(arrangement: GroupArrangement): string {
    switch (arrangement.kind) {
    case 'focus':
        return `focus:${arrangement.strip}`;
    case 'grid':
        return 'grid';
    case 'share':
        return `share:${arrangement.strip}:${arrangement.largeTiles ? 'large' : 'small'}`;
    default: {
        const unknown: never = arrangement;
        return unknown;
    }
    }
}

const pick = (tiles: Record<string, StageRect>, ids: string[]) => {
    const picked: Record<string, StageRect> = {};
    for (const id of ids) {
        picked[id] = tiles[id];
    }
    return picked;
};

// The column count that gives the largest 16:9 tiles for this many people.
function bestColumns(count: number, width: number, height: number) {
    let best = {columns: 1, tileWidth: 0};
    for (let columns = 1; columns <= count; columns++) {
        const rows = Math.ceil(count / columns);
        const byWidth = (width - ((columns - 1) * GRID_GAP_PX)) / columns;
        const byHeight = ((height - ((rows - 1) * GRID_GAP_PX)) / rows) * TILE_ASPECT;
        const tileWidth = Math.min(byWidth, byHeight);
        if (tileWidth > best.tileWidth) {
            best = {columns, tileWidth};
        }
    }
    return best;
}

function gridRects(stage: Size, order: string[], page: number): GroupStageRects {
    const pageCount = Math.max(1, Math.ceil(order.length / GRID_PAGE_SIZE));
    const current = Math.min(Math.max(0, page), pageCount - 1);
    const onPage = order.slice(current * GRID_PAGE_SIZE, (current + 1) * GRID_PAGE_SIZE);
    const paged = pageCount > 1;

    const innerW = Math.max(0, stage.width - (GRID_PADDING_PX * 2) - (paged ? PAGER_ROOM_PX : 0));
    const innerH = Math.max(0, stage.height - (GRID_PADDING_PX * 2));
    const {columns, tileWidth} = bestColumns(onPage.length, innerW, innerH);
    const width = Math.max(0, Math.floor(tileWidth));
    const height = Math.round(width / TILE_ASPECT);
    const rows = Math.ceil(onPage.length / columns);
    const startY = Math.round((stage.height - ((rows * height) + ((rows - 1) * GRID_GAP_PX))) / 2);

    const tiles: Record<string, StageRect> = {};
    onPage.forEach((id, index) => {
        const row = Math.floor(index / columns);
        const inRow = Math.min(columns, onPage.length - (row * columns));
        const rowStartX = Math.round((stage.width - ((inRow * width) + ((inRow - 1) * GRID_GAP_PX))) / 2);
        tiles[id] = {
            x: rowStartX + ((index % columns) * (width + GRID_GAP_PX)),
            y: startY + (row * (height + GRID_GAP_PX)),
            width,
            height,
        };
    });

    const pagerY = Math.round((stage.height - FILMSTRIP_PAGER_PX) / 2);
    const pagerBox = {width: FILMSTRIP_PAGER_PX, height: FILMSTRIP_PAGER_PX};
    return {
        tiles,
        onPage,
        featured: null,
        share: null,
        pager: paged ? {
            prev: {x: GRID_PADDING_PX, y: pagerY, ...pagerBox},
            next: {x: stage.width - GRID_PADDING_PX - FILMSTRIP_PAGER_PX, y: pagerY, ...pagerBox},
            page: current,
            pageCount,
            onPage,
        } : null,
    };
}

function stripped(stage: Size, strip: ShareFilmstrip, largeTiles: boolean, ids: string[], page: number) {
    const rects = stripRects(stage, strip, largeTiles, ids, page);
    const onPage = rects.pager ? rects.pager.onPage : ids;
    return {tiles: pick(rects.tiles, onPage), onPage, main: rects.main, pager: rects.pager};
}

export function groupStageRects(stage: Size, arrangement: GroupArrangement, order: string[], featuredID: string | null, page: number): GroupStageRects {
    switch (arrangement.kind) {
    case 'grid':
        return gridRects(stage, order, page);
    case 'share': {
        const {tiles, onPage, main, pager} = stripped(stage, arrangement.strip, arrangement.largeTiles, order, page);
        return {tiles, onPage, featured: null, share: main, pager};
    }
    case 'focus': {
        if (!featuredID || !order.includes(featuredID)) {
            return gridRects(stage, order, page);
        }
        const others = order.filter((id) => id !== featuredID);
        if (others.length === 0) {
            const featured = {
                x: SHARE_PADDING_PX,
                y: SHARE_PADDING_PX,
                width: Math.max(0, stage.width - (SHARE_PADDING_PX * 2)),
                height: Math.max(0, stage.height - (SHARE_PADDING_PX * 2)),
            };
            return {tiles: {}, onPage: [], featured, share: null, pager: null};
        }
        const {tiles, onPage, main, pager} = stripped(stage, arrangement.strip, false, others, page);
        return {tiles, onPage, featured: main, share: null, pager};
    }
    default: {
        const unknown: never = arrangement;
        return unknown;
    }
    }
}
