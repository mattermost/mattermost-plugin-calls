// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {arrangementKey, filmstripLayout, pipSelfSize, STAGE_MOVE_TRANSITION, stageMoveTransition, stageRects} from './stage_motion';

describe('stage_motion', () => {
    const matchMedia = window.matchMedia;

    afterEach(() => {
        window.matchMedia = matchMedia;
    });

    test('glides tiles between layouts', () => {
        window.matchMedia = jest.fn().mockReturnValue({matches: false});

        expect(stageMoveTransition()).toEqual(STAGE_MOVE_TRANSITION);
    });

    test('snaps when reduced motion is on', () => {
        window.matchMedia = jest.fn().mockReturnValue({matches: true});

        expect(stageMoveTransition()).toEqual({duration: 0});
    });

    test('clamps the floating self view width between 160 and 280 at 16:9', () => {
        expect(pipSelfSize({width: 500, height: 400})).toEqual({width: 160, height: 90});
        expect(pipSelfSize({width: 1000, height: 600})).toEqual({width: 220, height: 124});
        expect(pipSelfSize({width: 2000, height: 1000})).toEqual({width: 280, height: 158});
    });

    test('gives each layout and share variant a distinct arrangement key', () => {
        expect(arrangementKey({kind: 'pip'})).toBe('pip');
        expect(arrangementKey({kind: 'side'})).toBe('side');
        expect(arrangementKey({kind: 'grid'})).toBe('grid');
        expect(arrangementKey({kind: 'share', filmstrip: 'top', largeTiles: false})).toBe('share:top:small');
        expect(arrangementKey({kind: 'share', filmstrip: 'side', largeTiles: false})).toBe('share:side:small');
        expect(arrangementKey({kind: 'share', filmstrip: 'side', largeTiles: true})).toBe('share:side:large');
    });

    test('fills the stage for pip', () => {
        expect(stageRects({width: 1200, height: 700}, {kind: 'pip'})).toEqual({
            other: {x: 0, y: 0, width: 1200, height: 700},
            self: null,
            share: null,
            pager: null,
        });
    });

    test('stretches the left viewport to the full stage height in side view', () => {
        const rects = stageRects({width: 1200, height: 700}, {kind: 'side'});

        expect(rects.other).toEqual({x: 8, y: 8, width: 880, height: 684});
        expect(rects.self).toEqual({x: 896, y: 267, width: 296, height: 167});
        expect(rects.share).toBeNull();
        expect(rects.pager).toBeNull();
    });

    test('centers two equal 16:9 tiles in grid view', () => {
        const rects = stageRects({width: 1200, height: 700}, {kind: 'grid'});

        expect(rects.other.width).toBeCloseTo(580);
        expect(rects.other.height).toBeCloseTo(326.25);
        expect(rects.other.x).toBeCloseTo(16);
        expect(rects.other.y).toBeCloseTo(186.875);
        expect(rects.self).toEqual({
            x: rects.other.x + rects.other.width + 8,
            y: rects.other.y,
            width: rects.other.width,
            height: rects.other.height,
        });
        expect(rects.share).toBeNull();
    });

    test('fits grid tiles inside a short wide stage without overflowing height', () => {
        const rects = stageRects({width: 1200, height: 300}, {kind: 'grid'});

        expect(rects.other.height).toBeCloseTo(268);
        expect(rects.other.width).toBeCloseTo(268 * (16 / 9));
        expect(rects.other.y).toBeCloseTo(16);
        expect(rects.self?.height).toBeCloseTo(268);
    });

    test('places the filmstrip across the top above the share in Speaker view', () => {
        const rects = stageRects({width: 1200, height: 700}, {kind: 'share', filmstrip: 'top', largeTiles: false});

        expect(rects.other).toEqual({x: 396, y: 8, width: 200, height: 113});
        expect(rects.self).toEqual({x: 604, y: 8, width: 200, height: 113});
        expect(rects.share).toEqual({x: 8, y: 129, width: 1184, height: 563});
    });

    test('places the filmstrip on the right beside the share in Speaker with side strip view', () => {
        const rects = stageRects({width: 1200, height: 700}, {kind: 'share', filmstrip: 'side', largeTiles: false});

        expect(rects.share).toEqual({x: 8, y: 8, width: 976, height: 684});
        expect(rects.other).toEqual({x: 992, y: 233, width: 200, height: 113});
        expect(rects.self).toEqual({x: 992, y: 354, width: 200, height: 113});
    });

    test('uses larger right-column tiles beside the share in Grid view', () => {
        const rects = stageRects({width: 1200, height: 700}, {kind: 'share', filmstrip: 'side', largeTiles: true});

        expect(rects.share).toEqual({x: 8, y: 8, width: 816, height: 684});
        expect(rects.other).toEqual({x: 832, y: 143, width: 360, height: 203});
        expect(rects.self).toEqual({x: 832, y: 354, width: 360, height: 203});
    });

    test('centers a single self tile in the share filmstrip when the other person is absent', () => {
        const top = stageRects({width: 1200, height: 700}, {kind: 'share', filmstrip: 'top', largeTiles: false}, false);
        expect(top.self).toEqual({x: 500, y: 8, width: 200, height: 113});

        const side = stageRects({width: 1200, height: 700}, {kind: 'share', filmstrip: 'side', largeTiles: false}, false);
        expect(side.self).toEqual({x: 992, y: 294, width: 200, height: 113});
    });

    describe('filmstrip paging', () => {
        const top = {kind: 'share', filmstrip: 'top', largeTiles: false} as const;
        const side = {kind: 'share', filmstrip: 'side', largeTiles: false} as const;
        const grid = {kind: 'share', filmstrip: 'side', largeTiles: true} as const;

        test.each([
            ['the top strip', {width: 1200, height: 700}, top],
            ['the side column', {width: 1200, height: 700}, side],
            ['the grid column', {width: 1200, height: 700}, grid],
        ])('does not page %s when every tile fits', (_, stage, arrangement) => {
            expect(filmstripLayout(stage, arrangement, 2).pageCount).toBe(1);
            expect(stageRects(stage, arrangement).pager).toBeNull();
        });

        test('keeps top strip tiles at their size and shows one per page on a narrow stage', () => {
            expect(filmstripLayout({width: 300, height: 700}, top, 2)).toEqual({tile: {width: 200, height: 113}, perPage: 1, pageCount: 2});
        });

        test('never makes column tiles narrower than 160px, or 200px in Grid, while they fit between the buttons', () => {
            expect(filmstripLayout({width: 1200, height: 260}, side, 2).tile.width).toBeGreaterThanOrEqual(160);
            expect(filmstripLayout({width: 1200, height: 230}, grid, 2)).toEqual({tile: {width: 238, height: 134}, perPage: 1, pageCount: 2});
        });

        test('shrinks a column tile only as far as it needs to fit between the buttons', () => {
            expect(filmstripLayout({width: 1200, height: 180}, side, 2)).toEqual({tile: {width: 149, height: 84}, perPage: 1, pageCount: 2});
        });

        test('puts you on the first page of the top strip, with the buttons beside you', () => {
            const rects = stageRects({width: 300, height: 700}, top, true, 0);

            expect(rects.self).toEqual({x: 50, y: 8, width: 200, height: 113});
            expect(rects.other.x).toBe(258);
            expect(rects.share).toEqual({x: 8, y: 129, width: 284, height: 563});
            expect(rects.pager).toEqual({
                prev: {x: 10, y: 49, width: 32, height: 32},
                next: {x: 258, y: 49, width: 32, height: 32},
                page: 0,
                pageCount: 2,
                onPage: ['self'],
            });
        });

        test('shows the other person on the next page', () => {
            const rects = stageRects({width: 300, height: 700}, top, true, 1);

            expect(rects.other).toEqual({x: 50, y: 8, width: 200, height: 113});
            expect(rects.self?.x).toBe(-158);
            expect(rects.pager?.onPage).toEqual(['other']);
            expect(rects.pager?.page).toBe(1);
        });

        test('keeps the page in range when it is past the last one', () => {
            expect(stageRects({width: 300, height: 700}, top, true, 5).pager?.page).toBe(1);
        });

        test('puts the buttons above and below the side column', () => {
            const rects = stageRects({width: 1200, height: 180}, side, true, 0);

            expect(rects.self).toEqual({x: 1043, y: 48, width: 149, height: 84});
            expect(rects.share).toEqual({x: 8, y: 8, width: 1027, height: 164});
            expect(rects.pager?.prev).toEqual({x: 1102, y: 8, width: 32, height: 32});
            expect(rects.pager?.next).toEqual({x: 1102, y: 140, width: 32, height: 32});
        });

        test('shrinks a top strip tile only as far as it needs to fit between the buttons', () => {
            expect(filmstripLayout({width: 250, height: 700}, top, 2)).toEqual({tile: {width: 154, height: 87}, perPage: 1, pageCount: 2});
        });

        test.each([
            [416, 196],
            [417, 196],
            [418, 197],
        ])('fits two top strip tiles on a %ipx-wide stage without paging', (stageWidth, tileWidth) => {
            const layout = filmstripLayout({width: stageWidth, height: 700}, top, 2);

            expect(layout.tile.width).toBe(tileWidth);
            expect(layout.pageCount).toBe(1);
            expect(stageRects({width: stageWidth, height: 700}, top).pager).toBeNull();
        });

        test('shrinks top strip tiles below the minimum width so a very short stage still shows the share', () => {
            const rects = stageRects({width: 1200, height: 100}, top);

            expect(rects.self).toEqual({x: 604, y: 8, width: 74, height: 42});
            expect(rects.share).toEqual({x: 8, y: 58, width: 1184, height: 34});
        });

        test('keeps the minimum top strip tile size when the stage has enough height', () => {
            expect(filmstripLayout({width: 1200, height: 200}, top, 2).tile).toEqual({width: 160, height: 90});
        });

        test('handles any number of people', () => {
            expect(filmstripLayout({width: 800, height: 700}, top, 6)).toEqual({tile: {width: 200, height: 113}, perPage: 3, pageCount: 2});
        });
    });
});
