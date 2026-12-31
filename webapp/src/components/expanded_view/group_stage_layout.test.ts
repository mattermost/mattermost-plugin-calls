// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getGroupArrangement, GRID_PAGE_SIZE, groupArrangementKey, groupStageRects} from './group_stage_layout';
import type {StageRect} from './stage_motion';

const ids = (count: number) => Array.from({length: count}, (_, i) => (i === 0 ? 'me' : `p${i}`));

const inside = (rect: StageRect, stage: {width: number; height: number}) =>
    rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= stage.width && rect.y + rect.height <= stage.height;

const overlaps = (a: StageRect, b: StageRect) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('getGroupArrangement', () => {
    test.each([
        ['speaker', false, {kind: 'focus', strip: 'top'}],
        ['speaker-side', false, {kind: 'focus', strip: 'side'}],
        ['grid', false, {kind: 'grid'}],
        ['speaker', true, {kind: 'share', strip: 'top', largeTiles: false}],
        ['speaker-side', true, {kind: 'share', strip: 'side', largeTiles: false}],
        ['grid', true, {kind: 'share', strip: 'side', largeTiles: true}],
    ] as const)('maps %s (sharing: %s)', (view, sharing, expected) => {
        expect(getGroupArrangement(view, sharing)).toEqual(expected);
    });

    test('gives each arrangement a distinct key', () => {
        const keys = [
            groupArrangementKey({kind: 'focus', strip: 'top'}),
            groupArrangementKey({kind: 'focus', strip: 'side'}),
            groupArrangementKey({kind: 'grid'}),
            groupArrangementKey({kind: 'share', strip: 'top', largeTiles: false}),
            groupArrangementKey({kind: 'share', strip: 'side', largeTiles: false}),
            groupArrangementKey({kind: 'share', strip: 'side', largeTiles: true}),
        ];
        expect(new Set(keys).size).toBe(keys.length);
    });
});

describe('groupStageRects', () => {
    const stage = {width: 1280, height: 720};

    describe('grid', () => {
        test('lays 4 people out as 2 rows of 2 equal tiles inside the stage', () => {
            const rects = groupStageRects(stage, {kind: 'grid'}, ids(4), null, 0);

            expect(rects.onPage).toEqual(ids(4));
            expect(rects.pager).toBeNull();
            expect(rects.featured).toBeNull();
            expect(rects.share).toBeNull();

            const tiles = ids(4).map((id) => rects.tiles[id]);
            expect(new Set(tiles.map((t) => t.width)).size).toBe(1);
            expect(new Set(tiles.map((t) => t.y)).size).toBe(2);
            for (const tile of tiles) {
                expect(inside(tile, stage)).toBe(true);
            }
            for (let i = 0; i < tiles.length; i++) {
                for (let j = i + 1; j < tiles.length; j++) {
                    expect(overlaps(tiles[i], tiles[j])).toBe(false);
                }
            }
        });

        test('picks the column count that makes the tiles largest', () => {
            const wide = {width: 1600, height: 500};
            const rects = groupStageRects(wide, {kind: 'grid'}, ids(3), null, 0);

            expect(new Set(ids(3).map((id) => rects.tiles[id].y)).size).toBe(1);
        });

        test('keeps 9 people on one page', () => {
            const rects = groupStageRects(stage, {kind: 'grid'}, ids(GRID_PAGE_SIZE), null, 0);

            expect(rects.onPage).toHaveLength(9);
            expect(rects.pager).toBeNull();
        });

        test('pages 10 people, 9 at a time, in order', () => {
            const order = ids(10);

            const first = groupStageRects(stage, {kind: 'grid'}, order, null, 0);
            expect(first.pager).toMatchObject({page: 0, pageCount: 2});
            expect(first.onPage).toEqual(order.slice(0, 9));
            expect(Object.keys(first.tiles).sort()).toEqual([...first.onPage].sort());

            const second = groupStageRects(stage, {kind: 'grid'}, order, null, 1);
            expect(second.pager).toMatchObject({page: 1, pageCount: 2});
            expect(second.onPage).toEqual([order[9]]);
            expect(inside(second.tiles[order[9]], stage)).toBe(true);
            expect(inside(second.pager!.prev, stage) && inside(second.pager!.next, stage)).toBe(true);
        });

        test('falls back to the last page when people leave', () => {
            const rects = groupStageRects(stage, {kind: 'grid'}, ids(9), null, 1);

            expect(rects.pager).toBeNull();
            expect(rects.onPage).toHaveLength(9);
        });
    });

    describe('focus', () => {
        test('puts the featured person below a strip of everyone else, in order', () => {
            const order = ids(4);
            const rects = groupStageRects(stage, {kind: 'focus', strip: 'top'}, order, order[2], 0);

            expect(rects.onPage).toEqual([order[0], order[1], order[3]]);
            expect(rects.tiles[order[2]]).toBeUndefined();
            expect(rects.share).toBeNull();
            for (const id of rects.onPage) {
                expect(rects.tiles[id].y + rects.tiles[id].height).toBeLessThanOrEqual(rects.featured!.y);
            }
            expect(inside(rects.featured!, stage)).toBe(true);
        });

        test('puts the strip beside the featured person in the side view', () => {
            const order = ids(4);
            const rects = groupStageRects(stage, {kind: 'focus', strip: 'side'}, order, order[1], 0);

            for (const id of rects.onPage) {
                expect(rects.tiles[id].x).toBeGreaterThanOrEqual(rects.featured!.x + rects.featured!.width);
            }
        });

        test('fills the stage with you when you are alone', () => {
            const rects = groupStageRects(stage, {kind: 'focus', strip: 'top'}, ['me'], 'me', 0);

            expect(rects.onPage).toEqual([]);
            expect(rects.pager).toBeNull();
            expect(rects.featured).toEqual({x: 8, y: 8, width: 1264, height: 704});
        });
    });

    describe('share', () => {
        test('shows the share with everyone in the strip and nobody featured', () => {
            const order = ids(4);
            const rects = groupStageRects(stage, {kind: 'share', strip: 'side', largeTiles: true}, order, order[1], 0);

            expect(rects.share).not.toBeNull();
            expect(rects.featured).toBeNull();
            const shown = rects.pager ? rects.onPage : order;
            for (const id of shown) {
                expect(rects.tiles[id]).toBeDefined();
                expect(overlaps(rects.tiles[id], rects.share!)).toBe(false);
            }
        });
    });
});
