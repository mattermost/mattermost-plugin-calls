// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, renderHook} from '@testing-library/react';
import {animate} from 'motion/react';
import {createElement} from 'react';

import {
    CHAT_DRAWER_CLOSE_TIMEOUT_MS,
    chatDrawerCloseMotion,
    DRAWER_ID,
    DRAWER_SLIDE_TRANSITION,
    isChatDrawerCloseRequest,
    TemporaryClassChatDrawerOpenMotion,
    useChatDrawerOpenMotion,
} from './chat_drawer_motion';

jest.mock('motion/react', () => ({animate: jest.fn()}));

const DRAWER_WIDTH = 400;

describe('chat drawer motion', () => {
    const matchMedia = window.matchMedia;
    const animateMock = animate as unknown as jest.Mock;
    let resolveAnimation: () => void;
    let stop: jest.Mock;
    let fadeCount: number;
    let animations: Array<{to: Record<string, string | number>, resolve: () => void}>;

    const addDrawer = (width = DRAWER_WIDTH) => {
        const drawer = document.createElement('div');
        drawer.id = DRAWER_ID;
        Object.defineProperty(drawer, 'offsetWidth', {value: width});
        document.body.appendChild(drawer);
        return drawer;
    };

    const openChat = () => {
        const hook = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});
        hook.rerender({open: true});
        return hook;
    };

    beforeEach(() => {
        window.matchMedia = jest.fn().mockReturnValue({matches: false});
        stop = jest.fn();
        fadeCount = 0;
        animations = [];
        animateMock.mockImplementation((_el: HTMLElement, to: Record<string, string>) => {
            if ('opacity' in to) {
                fadeCount++;
            }
            const finished = new Promise<void>((resolve) => {
                resolveAnimation = resolve;
                animations.push({to, resolve});
            });
            return {then: finished.then.bind(finished), stop};
        });
    });

    afterEach(() => {
        window.matchMedia = matchMedia;
        animateMock.mockReset();
        document.body.innerHTML = '';
    });

    describe('opening', () => {
        test('slides the drawer in hidden, fades it in, and then clears its styles', async () => {
            const drawer = addDrawer();
            openChat();

            expect(drawer.style.width).toBe('0px');
            expect(drawer.style.opacity).toBe('0');
            expect(drawer.style.transition).toBe('none');
            expect(animateMock).toHaveBeenCalledWith(drawer, {width: `${DRAWER_WIDTH}px`}, DRAWER_SLIDE_TRANSITION);
            expect(fadeCount).toBe(0);

            await act(async () => {
                resolveAnimation();
            });
            expect(drawer.style.width).not.toBe('');
            expect(fadeCount).toBe(1);

            await act(async () => {
                resolveAnimation();
            });

            expect(drawer.style.width).toBe('');
            expect(drawer.style.opacity).toBe('');
            expect(drawer.style.transition).toBe('');
        });

        test('stops the slide and restores the drawer when chat closes mid-slide', () => {
            const drawer = addDrawer();
            const {rerender} = openChat();

            rerender({open: false});

            expect(stop).toHaveBeenCalled();
            expect(drawer.style.width).toBe('');
        });

        test('keeps waiting for the drawer while other content renders first', async () => {
            openChat();

            await act(async () => {
                document.body.appendChild(document.createElement('div'));
                await Promise.resolve();
            });
            expect(animateMock).not.toHaveBeenCalled();

            addDrawer();
            await Promise.resolve();

            expect(animateMock).toHaveBeenCalledTimes(1);
        });

        test('stops waiting for the drawer when chat closes before it appears', () => {
            const {rerender} = openChat();
            rerender({open: false});

            addDrawer();

            return Promise.resolve().then(() => {
                expect(animateMock).not.toHaveBeenCalled();
            });
        });

        test('leaves a drawer with no width alone', () => {
            const drawer = addDrawer(0);
            openChat();

            expect(animateMock).not.toHaveBeenCalled();
            expect(drawer.style.width).toBe('');
        });

        test('animates the drawer through the class bridge component', () => {
            const drawer = addDrawer();
            const {rerender} = render(createElement(TemporaryClassChatDrawerOpenMotion, {open: false}));

            rerender(createElement(TemporaryClassChatDrawerOpenMotion, {open: true}));

            expect(animateMock).toHaveBeenCalledWith(drawer, {width: `${DRAWER_WIDTH}px`}, DRAWER_SLIDE_TRANSITION);
        });

        test('does not animate a drawer that was already open on mount', () => {
            addDrawer();

            renderHook(() => useChatDrawerOpenMotion(true));

            expect(animateMock).not.toHaveBeenCalled();
        });

        test('leaves the drawer alone under reduced motion', () => {
            window.matchMedia = jest.fn().mockReturnValue({matches: true});
            const drawer = addDrawer();
            openChat();

            expect(animateMock).not.toHaveBeenCalled();
            expect(drawer.style.width).toBe('');
        });
    });

    describe('closing', () => {
        test('fades the drawer out before sliding it off screen', async () => {
            const drawer = addDrawer();
            let done = false;

            const closing = chatDrawerCloseMotion().then(() => {
                done = true;
            });
            await Promise.resolve();
            expect(animateMock).toHaveBeenCalledWith(drawer, {opacity: 0}, expect.anything());
            expect(animateMock).not.toHaveBeenCalledWith(drawer, {width: '0px'}, DRAWER_SLIDE_TRANSITION);

            resolveAnimation();
            await Promise.resolve();
            await Promise.resolve();
            expect(animateMock).toHaveBeenCalledWith(drawer, {width: '0px'}, DRAWER_SLIDE_TRANSITION);
            expect(done).toBe(false);

            resolveAnimation();
            await closing;

            expect(done).toBe(true);
        });

        test('does not fade the drawer back in when it closes before the slide in ends', async () => {
            const drawer = addDrawer();
            openChat();
            const slideIn = animations[0];

            const closing = chatDrawerCloseMotion();
            await Promise.resolve();
            slideIn.resolve();
            await act(async () => {
                await Promise.resolve();
            });

            expect(stop).toHaveBeenCalled();
            expect(animateMock).not.toHaveBeenCalledWith(drawer, {opacity: 1}, expect.anything());

            animations.at(-1)?.resolve();
            await Promise.resolve();
            await Promise.resolve();
            animations.at(-1)?.resolve();
            await expect(closing).resolves.toBeUndefined();
        });

        test('finishes closing even when its animation never ends', async () => {
            jest.useFakeTimers();
            try {
                addDrawer();
                let done = false;

                const closing = chatDrawerCloseMotion().then(() => {
                    done = true;
                });
                await jest.advanceTimersByTimeAsync(CHAT_DRAWER_CLOSE_TIMEOUT_MS - 1);
                expect(done).toBe(false);

                await jest.advanceTimersByTimeAsync(1);
                await closing;
                expect(done).toBe(true);
            } finally {
                jest.useRealTimers();
            }
        });

        test('resolves right away when there is no drawer', async () => {
            await chatDrawerCloseMotion();

            expect(animateMock).not.toHaveBeenCalled();
        });

        test('resolves right away under reduced motion', async () => {
            window.matchMedia = jest.fn().mockReturnValue({matches: true});
            addDrawer();

            await chatDrawerCloseMotion();

            expect(animateMock).not.toHaveBeenCalled();
        });

        test('resolves right away when the drawer has no width', async () => {
            addDrawer(0);

            await chatDrawerCloseMotion();

            expect(animateMock).not.toHaveBeenCalled();
        });
    });

    describe('close requests from core', () => {
        const keydown = (init: KeyboardEventInit) => new KeyboardEvent('keydown', {key: '.', ...init});

        let platformSpy: jest.SpyInstance;

        afterEach(() => {
            platformSpy.mockRestore();
        });

        test.each([
            ['Cmd+. on macOS', 'MacIntel', {metaKey: true}, true],
            ['Ctrl+. on Windows', 'Win32', {ctrlKey: true}, true],
            ['Ctrl+. on Linux', 'Linux x86_64', {ctrlKey: true}, true],
            ['Ctrl+. on macOS', 'MacIntel', {ctrlKey: true}, false],
            ['Cmd+. on Windows', 'Win32', {metaKey: true}, false],
            ['Cmd+. on Linux', 'Linux x86_64', {metaKey: true}, false],
            ['Ctrl+Alt+. on Windows', 'Win32', {ctrlKey: true, altKey: true}, false],
            ['Ctrl+Alt+. on Linux', 'Linux x86_64', {ctrlKey: true, altKey: true}, false],
            ['a plain period', 'Win32', {}, false],
            ['Cmd+Shift+. (expand) on macOS', 'MacIntel', {metaKey: true, shiftKey: true}, false],
            ['Ctrl+Shift+. (expand) on Windows', 'Win32', {ctrlKey: true, shiftKey: true}, false],
            ['Ctrl+, on Windows', 'Win32', {ctrlKey: true, key: ','}, false],
        ])('%s', (_, platform, init, expected) => {
            platformSpy = jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);

            expect(isChatDrawerCloseRequest(keydown(init))).toBe(expected);
        });

        const clickOn = (target: Element) => {
            const ev = new MouseEvent('click', {bubbles: true});
            Object.defineProperty(ev, 'target', {value: target});
            return ev;
        };

        test('recognizes a click on the drawer close button', () => {
            const drawer = addDrawer();
            const button = document.createElement('button');
            button.id = 'rhsCloseButton';
            const icon = document.createElement('i');
            button.appendChild(icon);
            drawer.appendChild(button);

            expect(isChatDrawerCloseRequest(clickOn(icon))).toBe(true);
        });

        test('ignores other clicks, including a close button outside the drawer', () => {
            const drawer = addDrawer();
            const inside = document.createElement('button');
            drawer.appendChild(inside);
            const outside = document.createElement('button');
            outside.id = 'rhsCloseButton';
            document.body.appendChild(outside);

            expect(isChatDrawerCloseRequest(clickOn(inside))).toBe(false);
            expect(isChatDrawerCloseRequest(clickOn(outside))).toBe(false);
        });
    });
});
