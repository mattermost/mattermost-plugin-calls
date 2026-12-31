// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, renderHook} from '@testing-library/react';
import React from 'react';
import {Provider} from 'react-redux';
import {CALL_EVENT} from 'src/clients/call/constants';
import {initialRootState} from 'src/reducers';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import {FEATURED_SWITCH_DELAY_MS, loudestOther, mergeStableOrder, pickFeatured, useFeaturedSession} from './group_stage_order';

describe('mergeStableOrder', () => {
    test('puts me first, then everyone in the order they arrive', () => {
        expect(mergeStableOrder([], ['b', 'me', 'a'], 'me')).toEqual(['me', 'b', 'a']);
    });

    test('keeps people where they were and adds newcomers at the end', () => {
        expect(mergeStableOrder(['me', 'b', 'a'], ['a', 'c', 'me', 'b'], 'me')).toEqual(['me', 'b', 'a', 'c']);
    });

    test('drops people who left', () => {
        expect(mergeStableOrder(['me', 'b', 'a'], ['me', 'a'], 'me')).toEqual(['me', 'a']);
    });

    test('works before my own session arrives', () => {
        expect(mergeStableOrder([], ['b', 'a'], 'me')).toEqual(['b', 'a']);
    });
});

describe('loudestOther', () => {
    const order = ['me', 'a', 'b', 'c'];

    test.each([
        ['nobody is speaking', [], null],
        ['the loudest is someone else', ['b', 'a'], 'b'],
        ['I am the loudest', ['me', 'c', 'a'], 'c'],
        ['only I am speaking', ['me'], null],
        ['the loudest is not in the call any more', ['gone', 'a'], 'a'],
    ])('when %s', (_, speakers, expected) => {
        expect(loudestOther(speakers, order, 'me')).toBe(expected);
    });
});

describe('pickFeatured', () => {
    const order = ['me', 'a', 'b', 'c'];

    test.each([
        ['features the first other person before anyone speaks', null, 'a'],
        ['features the speaker', 'b', 'b'],
        ['moves on when the speaker leaves', 'gone', 'a'],
        ['never features me while others are in the call', 'me', 'a'],
    ])('%s', (_, speaker, expected) => {
        expect(pickFeatured(speaker, order, 'me')).toBe(expected);
    });

    test('features me when I am alone', () => {
        expect(pickFeatured(null, ['me'], 'me')).toBe('me');
    });

    test('features nobody in an empty call', () => {
        expect(pickFeatured(null, [], 'me')).toBeNull();
    });
});

describe('useFeaturedSession receiving cameras ahead of a switch', () => {
    const order = ['me', 'p1', 'p2', 'p3'];
    let client: FakeCallClient;
    let log: string[];
    let held: Map<string, number>;

    const renderFeatured = (ids: string[] = order) => renderHook(({current}) => useFeaturedSession(current, 'me'), {
        initialProps: {current: ids},
        wrapper: ({children}: {children: React.ReactNode}) => React.createElement(Provider, {store: mockStore({'plugins-com.mattermost.calls': initialRootState})} as React.ComponentProps<typeof Provider>, children),
    });
    const speak = (...loudestFirst: string[]) => act(() => {
        client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, loudestFirst, loudestFirst.map((id) => `user-${id}`));
    });
    const waitForSwitch = () => act(() => {
        jest.advanceTimersByTime(FEATURED_SWITCH_DELAY_MS);
    });
    const receiving = () => [...held].filter(([, count]) => count > 0).map(([id]) => id).sort();

    beforeEach(() => {
        jest.useFakeTimers();
        client = installFakeCallClient();
        log = [];
        held = new Map();
        client.watchCamera.mockImplementation((sessionID: string) => {
            log.push(`watch ${sessionID}`);
            held.set(sessionID, (held.get(sessionID) ?? 0) + 1);
            let released = false;
            return () => {
                if (!released) {
                    released = true;
                    log.push(`release ${sessionID}`);
                    held.set(sessionID, (held.get(sessionID) ?? 0) - 1);
                }
            };
        });
    });

    afterEach(() => {
        window.callsClient = undefined;
        jest.useRealTimers();
    });

    test('receives the featured person\'s camera', () => {
        renderFeatured();

        expect(receiving()).toEqual(['p1']);
    });

    test('starts with a participant already marked as speaking', () => {
        client.channelID = 'channel';
        const {result} = renderHook(() => useFeaturedSession(order, 'me'), {
            wrapper: ({children}: {children: React.ReactNode}) => React.createElement(Provider, {
                store: mockStore({'plugins-com.mattermost.calls': {...initialRootState, speakingIDs: {channel: {p3: true}}}}),
            } as React.ComponentProps<typeof Provider>, children),
        });

        expect(result.current).toBe('p3');
        expect(receiving()).toEqual(['p3']);
    });

    test('starts receiving the next speaker\'s camera while waiting to switch to them', () => {
        const {result} = renderFeatured();

        speak('p3');

        expect(result.current).toBe('p1');
        expect(receiving()).toEqual(['p1', 'p3']);
    });

    test('keeps receiving the new speaker\'s camera through the switch, and lets the old one go', () => {
        const {result} = renderFeatured();

        speak('p3');
        waitForSwitch();

        expect(result.current).toBe('p3');
        expect(receiving()).toEqual(['p3']);
        expect(log.filter((entry) => entry.endsWith('p3'))).toEqual(['watch p3']);
    });

    test('lets the waiting speaker\'s camera go when someone else becomes loudest first', () => {
        renderFeatured();

        speak('p3');
        speak('p2');

        expect(receiving()).toEqual(['p1', 'p2']);
    });

    test('lets the waiting speaker\'s camera go when everyone falls silent', () => {
        renderFeatured();

        speak('p3');
        speak();

        expect(receiving()).toEqual(['p1']);
    });

    test('never receives my own camera, even when I am alone', () => {
        renderFeatured(['me']);
        speak('me');

        expect(client.watchCamera).not.toHaveBeenCalled();
    });

    test('lets every camera go when unmounted', () => {
        const {unmount} = renderFeatured();
        speak('p3');

        unmount();

        expect(receiving()).toEqual([]);
    });

    test('lets every camera go when a popped-out window closes, which runs no cleanups', () => {
        renderFeatured();
        speak('p3');

        act(() => {
            window.dispatchEvent(new Event('pagehide'));
        });

        expect(receiving()).toEqual([]);
        expect(client.listenerCount(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED)).toBe(0);
    });

    test('stops following who is speaking once unmounted', () => {
        const {unmount} = renderFeatured();
        expect(client.listenerCount(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED)).toBe(1);

        unmount();

        expect(client.listenerCount(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED)).toBe(0);
    });
});
