/**
 * @jest-environment node
 */

// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

describe('utils without a window', () => {
    let utils: typeof import('./utils');

    beforeAll(async () => {
        // Some imported modules touch window at load time.
        (global as {window?: unknown}).window = {};
        utils = await import('./utils');
        delete (global as {window?: unknown}).window;
    });

    test('getCallsClient', () => {
        expect(utils.getCallsClient()).toBeUndefined();
    });

    test('getWebappUtils', () => {
        expect(utils.getWebappUtils()).toBeUndefined();
    });

    test('shouldRenderCallsIncoming', () => {
        expect(utils.shouldRenderCallsIncoming()).toBe(false);
    });
});
