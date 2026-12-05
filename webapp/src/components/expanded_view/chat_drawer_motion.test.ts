// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, renderHook} from '@testing-library/react';
import {animate} from 'motion/react';
import {createElement} from 'react';

import {
    chatDrawerCloseMotion,
    DRAWER_CLOSE_TRANSITION,
    DRAWER_OPEN_TRANSITION,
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

    const addDrawer = (width = DRAWER_WIDTH) => {
        const drawer = document.createElement('div');
        drawer.id = 'sidebar-right';
        Object.defineProperty(drawer, 'offsetWidth', {value: width});
        document.body.appendChild(drawer);
        return drawer;
    };

    beforeEach(() => {
        window.matchMedia = jest.fn().mockReturnValue({matches: false});
        stop = jest.fn();
        fadeCount = 0;
        animateMock.mockImplementation((_el: HTMLElement, to: Record<string, string>) => {
            if ('opacity' in to) {
                fadeCount++;
            }
            const finished = new Promise<void>((resolve) => {
                resolveAnimation = resolve;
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
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});

            rerender({open: true});

            expect(drawer.style.width).toBe('0px');
            expect(drawer.style.opacity).toBe('0');
            expect(drawer.style.transition).toBe('none');
            expect(animateMock).toHaveBeenCalledWith(drawer, {width: `${DRAWER_WIDTH}px`}, DRAWER_OPEN_TRANSITION);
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

        test('waits for a drawer that is rendered after chat opens', () => {
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});

            rerender({open: true});
            expect(animateMock).not.toHaveBeenCalled();

            act(() => {
                addDrawer();
            });

            return Promise.resolve().then(() => {
                expect(animateMock).toHaveBeenCalledTimes(1);
            });
        });

        test('stops the slide and restores the drawer when chat closes mid-slide', () => {
            const drawer = addDrawer();
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});
            rerender({open: true});

            rerender({open: false});

            expect(stop).toHaveBeenCalled();
            expect(drawer.style.width).toBe('');
        });

        test('keeps waiting for the drawer while other content renders first', async () => {
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});
            rerender({open: true});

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
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});
            rerender({open: true});
            rerender({open: false});

            addDrawer();

            return Promise.resolve().then(() => {
                expect(animateMock).not.toHaveBeenCalled();
            });
        });

        test('leaves a drawer with no width alone', () => {
            const drawer = addDrawer(0);
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});

            rerender({open: true});

            expect(animateMock).not.toHaveBeenCalled();
            expect(drawer.style.width).toBe('');
        });

        test('animates the drawer through the class bridge component', () => {
            const drawer = addDrawer();
            const {rerender} = render(createElement(TemporaryClassChatDrawerOpenMotion, {open: false}));

            rerender(createElement(TemporaryClassChatDrawerOpenMotion, {open: true}));

            expect(animateMock).toHaveBeenCalledWith(drawer, {width: `${DRAWER_WIDTH}px`}, DRAWER_OPEN_TRANSITION);
        });

        test('does not animate a drawer that was already open on mount', () => {
            addDrawer();

            renderHook(() => useChatDrawerOpenMotion(true));

            expect(animateMock).not.toHaveBeenCalled();
        });

        test('leaves the drawer alone under reduced motion', () => {
            window.matchMedia = jest.fn().mockReturnValue({matches: true});
            const drawer = addDrawer();
            const {rerender} = renderHook(({open}) => useChatDrawerOpenMotion(open), {initialProps: {open: false}});

            rerender({open: true});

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
            expect(animateMock).not.toHaveBeenCalledWith(drawer, {width: '0px'}, DRAWER_CLOSE_TRANSITION);

            resolveAnimation();
            await Promise.resolve();
            await Promise.resolve();
            expect(animateMock).toHaveBeenCalledWith(drawer, {width: '0px'}, DRAWER_CLOSE_TRANSITION);
            expect(done).toBe(false);

            resolveAnimation();
            await closing;

            expect(done).toBe(true);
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
