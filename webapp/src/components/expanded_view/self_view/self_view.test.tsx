// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';
import {CurrentCallData, CurrentCallDataDefault} from 'src/types/types';

import {pipSelfSize} from '../stage_motion';
import SelfView from './self_view';
import {cornerPosition} from './self_view_position';

jest.mock('src/components/video_tile', () => ({
    __esModule: true,
    default: ({sessionID, isSelf, hideMuteState, hideName, hideOverlays}: {
        sessionID: string;
        isSelf?: boolean;
        hideMuteState?: boolean;
        hideName?: boolean;
        hideOverlays?: boolean;
    }) => (
        <div
            data-testid='video-tile'
            data-session-id={sessionID}
            data-is-self={String(Boolean(isSelf))}
            data-hide-mute-state={String(Boolean(hideMuteState))}
            data-hide-name={String(Boolean(hideName))}
            data-hide-overlays={String(Boolean(hideOverlays))}
        />
    ),
}));

const store = mockStore({'plugins-com.mattermost.calls_v2': {sessions: {}}, entities: {users: {profiles: {}}}});

const selfViewElement = (props: Partial<React.ComponentProps<typeof SelfView>> = {}) => (
    <Provider store={store}>
        <IntlProvider locale='en'>
            <SelfView
                sessionID='self-session'
                {...props}
            />
        </IntlProvider>
    </Provider>
);

const renderSelfView = (props: Partial<React.ComponentProps<typeof SelfView>> = {}) => render(selfViewElement(props));

const callData = () => window.currentCallData as CurrentCallData;
const tile = () => screen.getByTestId('calls-self-view-tile');
const announcer = () => screen.getByRole('status');

describe('SelfView', () => {
    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        window.currentCallData = {...CurrentCallDataDefault};
    });

    test('shows our own tile in the bottom right corner by default', () => {
        renderSelfView();

        expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-is-self', 'true');
        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-hide-mute-state', 'false');
        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-hide-name', 'false');
        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-hide-overlays', 'false');
        expect(tile()).toHaveAccessibleName('Self view, bottom right. Drag or use the arrow keys to move it.');
    });

    test('starts in the corner saved for the call', () => {
        callData().selfView = {corner: 'top-left', hidden: false};

        renderSelfView();

        expect(tile()).toHaveAttribute('data-corner', 'top-left');
    });

    test('moves between corners with the arrow keys and announces it', () => {
        renderSelfView();

        fireEvent.keyDown(tile(), {key: 'ArrowLeft'});
        expect(tile()).toHaveAttribute('data-corner', 'bottom-left');
        expect(announcer()).toHaveTextContent('Self view moved to bottom left');

        fireEvent.keyDown(tile(), {key: 'ArrowUp'});
        expect(tile()).toHaveAttribute('data-corner', 'top-left');
        expect(announcer()).toHaveTextContent('Self view moved to top left');
        expect(callData().selfView?.corner).toBe('top-left');
    });

    test('ignores an arrow key that points off the stage', () => {
        renderSelfView();

        fireEvent.keyDown(tile(), {key: 'ArrowRight'});

        expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
        expect(announcer()).toBeEmptyDOMElement();
    });

    test('moves to a corner from the Move self view submenu', async () => {
        const user = userEvent.setup();
        renderSelfView();

        await user.click(screen.getByRole('button', {name: 'Self view options'}));
        await user.click(screen.getByRole('menuitem', {name: 'Move self view'}));
        await user.click(screen.getByRole('menuitemradio', {name: 'Top right'}));

        expect(tile()).toHaveAttribute('data-corner', 'top-right');
        expect(announcer()).toHaveTextContent('Self view moved to top right');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('opens the submenu with the right arrow and closes it with the left arrow', async () => {
        const user = userEvent.setup();
        renderSelfView();

        await user.click(screen.getByRole('button', {name: 'Self view options'}));
        expect(screen.getByRole('menuitem', {name: 'Hide self view'})).toHaveFocus();

        await user.keyboard('{ArrowDown}');
        const moveItem = screen.getByRole('menuitem', {name: 'Move self view'});
        expect(moveItem).toHaveFocus();

        await user.keyboard('{ArrowRight}');
        expect(screen.getByRole('menuitemradio', {name: 'Bottom right'})).toHaveFocus();
        expect(moveItem).toHaveAttribute('aria-expanded', 'true');

        await user.keyboard('{ArrowLeft}');
        expect(screen.queryByRole('menuitemradio', {name: 'Bottom right'})).not.toBeInTheDocument();
        expect(moveItem).toHaveFocus();
    });

    test('returns focus to the options button when the menu closes with Escape', async () => {
        const user = userEvent.setup();
        renderSelfView();
        const optionsButton = screen.getByRole('button', {name: 'Self view options'});

        await user.click(optionsButton);
        await user.keyboard('{Escape}');

        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(optionsButton).toHaveFocus();
        expect(optionsButton).toHaveAttribute('aria-expanded', 'false');
    });

    test('hides to a Show self view button and comes back', async () => {
        const user = userEvent.setup();
        renderSelfView();

        await user.click(screen.getByRole('button', {name: 'Self view options'}));
        await user.click(screen.getByRole('menuitem', {name: 'Hide self view'}));

        expect(screen.queryByTestId('calls-self-view-tile')).not.toBeInTheDocument();
        expect(announcer()).toHaveTextContent('Self view hidden');
        expect(callData().selfView?.hidden).toBe(true);

        await user.click(screen.getByRole('button', {name: 'Show self view'}));

        expect(tile()).toBeInTheDocument();
        expect(announcer()).toHaveTextContent('Self view shown');
        expect(callData().selfView?.hidden).toBe(false);
    });

    test('moves focus to the Show self view button after hiding, and back to the view after showing it', async () => {
        const user = userEvent.setup();
        renderSelfView();

        await user.click(screen.getByRole('button', {name: 'Self view options'}));
        await user.keyboard('{Enter}');
        expect(screen.getByRole('button', {name: 'Show self view'})).toHaveFocus();

        await user.keyboard('{Enter}');
        expect(tile()).toHaveFocus();
    });

    test.each([
        ['shown', false],
        ['hidden', true],
    ])('does not take focus on first render while %s', (_, hidden) => {
        callData().selfView = {corner: 'bottom-right', hidden};
        renderSelfView();

        expect(document.body).toHaveFocus();
    });

    test.each([
        ['shown', false],
        ['hidden', true],
    ])('does not take focus when the view docks while %s', (_, hidden) => {
        callData().selfView = {corner: 'bottom-right', hidden};
        const {rerender} = renderSelfView();

        rerender(selfViewElement({docked: true}));
        expect(screen.getByTestId('calls-stage-self-tile')).toBeInTheDocument();
        expect(document.body).toHaveFocus();

        rerender(selfViewElement());
        expect(document.body).toHaveFocus();
    });

    test('opens the options menu on a right-click and returns focus to the view when it closes', async () => {
        const user = userEvent.setup();
        renderSelfView();

        expect(fireEvent.contextMenu(tile())).toBe(false);
        expect(screen.getByRole('menuitem', {name: 'Hide self view'})).toBeInTheDocument();

        await user.keyboard('{Escape}');

        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(tile()).toHaveFocus();
    });

    test('leaves a right-click on the options button to the browser', () => {
        renderSelfView();

        expect(fireEvent.contextMenu(screen.getByRole('button', {name: 'Self view options'}))).toBe(true);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('when docked, has no options menu and leaves a right-click to the browser', () => {
        renderSelfView({docked: true});

        expect(screen.queryByRole('button', {name: 'Self view options'})).not.toBeInTheDocument();
        expect(fireEvent.contextMenu(screen.getByTestId('calls-stage-self-tile'))).toBe(true);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('hides itself from screen readers while docked off the current filmstrip page', () => {
        renderSelfView({docked: true, offPage: true});

        expect(screen.getByTestId('calls-stage-self-tile')).toHaveClass('StageTile--offPage');
        expect(screen.getByTestId('calls-stage-self-tile')).toHaveAttribute('aria-hidden', 'true');
    });

    test('keeps the corner it was in when shown again', async () => {
        const user = userEvent.setup();
        callData().selfView = {corner: 'top-left', hidden: true};
        renderSelfView();

        await user.click(screen.getByRole('button', {name: 'Show self view'}));

        expect(tile()).toHaveAttribute('data-corner', 'top-left');
    });

    describe('options menu keyboard', () => {
        const optionsButton = () => screen.getByRole('button', {name: 'Self view options'});
        const item = (name: string) => screen.getByRole('menuitem', {name});
        const cornerItem = (name: string) => screen.getByRole('menuitemradio', {name});

        test('Home, End and ArrowUp move between items, wrapping at the ends', async () => {
            const user = userEvent.setup();
            renderSelfView();
            await user.click(optionsButton());
            expect(item('Hide self view')).toHaveFocus();

            await user.keyboard('{End}');
            expect(item('Move self view')).toHaveFocus();

            await user.keyboard('{Home}');
            expect(item('Hide self view')).toHaveFocus();

            await user.keyboard('{ArrowUp}');
            expect(item('Move self view')).toHaveFocus();
        });

        test('Tab closes the menu without pulling focus back to the options button', async () => {
            const user = userEvent.setup();
            renderSelfView();
            await user.click(optionsButton());

            await user.keyboard('{Tab}');

            expect(screen.queryByRole('menu')).not.toBeInTheDocument();
            expect(optionsButton()).toHaveAttribute('aria-expanded', 'false');
            expect(optionsButton()).not.toHaveFocus();
        });

        test('a mousedown outside closes the menu, but one inside does not', async () => {
            const user = userEvent.setup();
            renderSelfView();
            await user.click(optionsButton());

            fireEvent.mouseDown(item('Move self view'));
            expect(screen.getByRole('menu')).toBeInTheDocument();

            fireEvent.mouseDown(document.body);
            expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        });

        test('the submenu supports Home, End and arrows, and Escape returns to the Move item', async () => {
            const user = userEvent.setup();
            renderSelfView();
            await user.click(optionsButton());
            await user.click(item('Move self view'));
            expect(cornerItem('Bottom right')).toHaveFocus();

            await user.keyboard('{Home}');
            expect(cornerItem('Top left')).toHaveFocus();
            await user.keyboard('{ArrowDown}');
            expect(cornerItem('Top right')).toHaveFocus();
            await user.keyboard('{End}');
            expect(cornerItem('Bottom right')).toHaveFocus();

            await user.keyboard('{Escape}');

            expect(screen.queryByRole('menuitemradio', {name: 'Bottom right'})).not.toBeInTheDocument();
            expect(item('Move self view')).toHaveFocus();
            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
        });

        test('Tab in the submenu closes the whole menu', async () => {
            const user = userEvent.setup();
            renderSelfView();
            await user.click(optionsButton());
            await user.click(item('Move self view'));

            await user.keyboard('{Tab}');

            expect(screen.queryByRole('menu')).not.toBeInTheDocument();
            expect(optionsButton()).toHaveAttribute('aria-expanded', 'false');
        });
    });

    describe('on a measured stage', () => {
        // A 1000 x 600 stage gives a 220 x 124 floating view, 16px in from the corners.
        const stageSize = {width: 1000, height: 600};
        const BOTTOM_RIGHT = 'translateX(764px) translateY(460px)';

        const press = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientX: number, clientY: number) => {
            const event = new MouseEvent(type.toLowerCase(), {bubbles: true, clientX, clientY, button: 0});
            Object.defineProperties(event, {pointerId: {value: 1}, isPrimary: {value: true}, timeStamp: {value: 1}});
            act(() => {
                tile().dispatchEvent(event);
            });
        };

        test('lands straight in its corner, at the stage-sized width, when shown again', async () => {
            const user = userEvent.setup();
            renderSelfView({stageSize, layoutKey: 'pip'});
            await user.click(screen.getByRole('button', {name: 'Self view options'}));
            await user.click(screen.getByRole('menuitem', {name: 'Hide self view'}));

            await user.click(screen.getByRole('button', {name: 'Show self view'}));

            expect(tile().style.width).toBe('220px');
            expect(tile().style.transform).toBe(BOTTOM_RIGHT);
        });

        test('ends a drag when the layout changes under it and moves to its docked place', async () => {
            const {rerender} = renderSelfView({stageSize, layoutKey: 'pip'});
            press('pointerDown', 900, 500);
            press('pointerMove', 600, 300);
            expect(tile()).toHaveClass('SelfView__tile--dragging');

            const dockRect = {x: 896, y: 267, width: 296, height: 167};
            rerender(selfViewElement({stageSize, layoutKey: 'side', docked: true, dockRect}));

            const docked = screen.getByTestId('calls-stage-self-tile');
            expect(docked).not.toHaveClass('SelfView__tile--dragging');
            await waitFor(() => {
                expect(docked.style.width).toBe('296px');
                expect(docked.style.transform).toBe('translateX(896px) translateY(267px)');
            });
        });

        test('stays under the pointer when the stage resizes mid-drag', () => {
            const {rerender} = renderSelfView({stageSize, layoutKey: 'pip'});
            press('pointerDown', 900, 500);
            press('pointerMove', 600, 300);
            const dragged = tile().style.transform;

            rerender(selfViewElement({stageSize: {width: 900, height: 600}, layoutKey: 'pip'}));

            expect(tile().style.transform).toBe(dragged);
            expect(tile()).toHaveClass('SelfView__tile--dragging');
        });

        test.each([
            ['released', 'pointerUp' as const],
            ['cancelled', 'pointerCancel' as const],
        ])('takes the size for a stage that resized mid-drag once the drag is %s', async (_, end) => {
            const resized = {width: 900, height: 600};
            const size = pipSelfSize(resized);
            const target = cornerPosition('bottom-right', resized, size);
            const {rerender} = renderSelfView({stageSize, layoutKey: 'pip'});
            await waitFor(() => expect(tile().style.width).toBe('220px'));
            press('pointerDown', 900, 500);
            press('pointerMove', 850, 450);

            rerender(selfViewElement({stageSize: resized, layoutKey: 'pip'}));
            await act(() => new Promise<void>((resolve) => {
                requestAnimationFrame(() => resolve());
            }));
            expect(tile().style.width).toBe('220px');

            press(end, 850, 450);

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            await waitFor(() => {
                expect(tile().style.width).toBe(`${size.width}px`);
                expect(tile().style.height).toBe(`${size.height}px`);
                expect(tile().style.transform).toBe(`translateX(${target.x}px) translateY(${target.y}px)`);
            });
        });

        test('keeps its size after a drag without a stage resize', async () => {
            renderSelfView({stageSize, layoutKey: 'pip'});
            press('pointerDown', 900, 500);
            press('pointerMove', 850, 450);
            press('pointerUp', 850, 450);

            await waitFor(() => expect(tile().style.transform).toBe(BOTTOM_RIGHT));
            expect(tile().style.width).toBe('220px');
            expect(tile().style.height).toBe('124px');
        });

        test('glides on to its corner of the resized stage when the stage resizes mid-move', async () => {
            const {rerender} = renderSelfView({stageSize, layoutKey: 'pip'});
            MotionGlobalConfig.skipAnimations = false;
            try {
                fireEvent.keyDown(tile(), {key: 'ArrowUp'});
                expect(tile()).toHaveAttribute('data-corner', 'top-right');

                const resized = {width: 800, height: 500};
                const size = pipSelfSize(resized);
                const target = cornerPosition('top-right', resized, size);
                rerender(selfViewElement({stageSize: resized, layoutKey: 'pip'}));

                expect(tile().style.transform).not.toBe(`translateX(${target.x}px) translateY(${target.y}px)`);
                await waitFor(() => {
                    expect(tile().style.transform).toBe(`translateX(${target.x}px) translateY(${target.y}px)`);
                    expect(tile().style.width).toBe(`${size.width}px`);
                }, {timeout: 2000});
            } finally {
                MotionGlobalConfig.skipAnimations = true;
            }
        });

        test('ignores keys other than Escape during a drag', () => {
            renderSelfView({stageSize, layoutKey: 'pip'});
            press('pointerDown', 900, 500);
            press('pointerMove', 600, 300);

            fireEvent.keyDown(window, {key: 'a'});

            expect(tile()).toHaveClass('SelfView__tile--dragging');
        });
    });

    describe('dragging', () => {
        // With the default sizes, the view's corner positions inside the 16px margin.
        const TOP_LEFT = {x: 16, y: 16};
        const BOTTOM_RIGHT = {x: 784, y: 472};

        const originalResizeObserver = window.ResizeObserver;

        let stage: {width: number; height: number};
        let resize: () => void;
        let disconnect: jest.Mock;

        // jsdom has no layout, so the stage and the view get fixed sizes.
        beforeEach(() => {
            // Like the browser's, it reports the stage's size as soon as it starts observing.
            disconnect = jest.fn();
            window.ResizeObserver = class {
                private callback: (entries: ResizeObserverEntry[]) => void;
                constructor(callback: (entries: ResizeObserverEntry[]) => void) {
                    this.callback = callback;
                }
                observe = (el: Element) => {
                    // The options menu's positioning observes elements too.
                    if (el.classList.contains('SelfView')) {
                        resize = () => act(() => this.callback([]));
                    }
                    this.callback([]);
                };
                disconnect = disconnect;
            } as unknown as typeof ResizeObserver;

            stage = {width: 1000, height: 600};
            const sizeOf = (el: HTMLElement, stageSize: number, view: number) => (el.classList.contains('SelfView') ? stageSize : view);
            jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function width(this: HTMLElement) {
                return sizeOf(this, stage.width, 200);
            });
            jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function height(this: HTMLElement) {
                return sizeOf(this, stage.height, 112);
            });
        });

        afterEach(() => {
            jest.restoreAllMocks();
            window.ResizeObserver = originalResizeObserver;
        });

        // Motion leaves a zero offset out of the transform.
        const offset = () => {
            const translate = (axis: 'X' | 'Y') => Number(new RegExp(`translate${axis}\\((-?[\\d.]+)px\\)`).exec(tile().style.transform)?.[1] ?? 0);
            return {x: translate('X'), y: translate('Y')};
        };

        // Motion draws on the next animation frame.
        const nextFrame = () => act(() => new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
        }));

        const expectOffset = (expected: {x: number; y: number}) => waitFor(() => expect(offset()).toEqual(expected));

        const withAnimations = async (run: () => Promise<void>) => {
            MotionGlobalConfig.skipAnimations = false;
            try {
                await run();
            } finally {
                MotionGlobalConfig.skipAnimations = true;
            }
        };

        const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientX: number, clientY: number, timeStamp: number) => {
            const event = new MouseEvent(type.toLowerCase(), {bubbles: true, clientX, clientY, button: 0});
            Object.defineProperties(event, {
                pointerId: {value: 1},
                isPrimary: {value: true},
                timeStamp: {value: timeStamp},
            });
            act(() => {
                tile().dispatchEvent(event);
            });
        };

        test('a drag toward the top left lands there', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            pointer('pointerMove', 100, 50, 100);
            pointer('pointerUp', 100, 50, 110);

            expect(tile()).toHaveAttribute('data-corner', 'top-left');
            expect(announcer()).toHaveTextContent('Self view moved to top left');
        });

        test('Escape cancels a drag and keeps the corner', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 100, 50, 50);
            fireEvent.keyDown(window, {key: 'Escape'});
            pointer('pointerUp', 100, 50, 60);

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            expect(announcer()).toBeEmptyDOMElement();
        });

        test('starts in its corner', async () => {
            renderSelfView();

            await expectOffset(BOTTOM_RIGHT);
        });

        test('springs into its new corner after a release, carrying the throw', () => withAnimations(async () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            pointer('pointerMove', 100, 50, 100);

            // Dragged past the stage's edge, so clamped to it.
            await expectOffset({x: 0, y: 22});

            pointer('pointerUp', 100, 50, 110);
            const seen: Array<{x: number; y: number}> = [];
            await waitFor(() => {
                seen.push(offset());
                expect(offset()).toEqual(TOP_LEFT);
            }, {timeout: 2000});

            expect(seen.length).toBeGreaterThan(2);
            expect(Math.min(...seen.map((point) => point.x))).toBeLessThan(0);
        }));

        test('jumps straight to the corner when reduced motion is preferred', () => withAnimations(async () => {
            Object.defineProperty(window, 'matchMedia', {
                configurable: true,
                writable: true,
                value: jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})),
            });
            try {
                renderSelfView();

                pointer('pointerDown', 900, 500, 1);
                pointer('pointerMove', 100, 50, 50);
                pointer('pointerUp', 100, 50, 60);
                await nextFrame();

                expect(tile()).toHaveAttribute('data-corner', 'top-left');
                expect(offset()).toEqual(TOP_LEFT);
            } finally {
                Reflect.deleteProperty(window, 'matchMedia');
            }
        }));

        test('a click without a real move leaves the view where it is', async () => {
            renderSelfView();
            await expectOffset(BOTTOM_RIGHT);

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 902, 501, 5);
            await nextFrame();
            expect(offset()).toEqual(BOTTOM_RIGHT);
            pointer('pointerUp', 902, 501, 10);
            await nextFrame();

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            expect(offset()).toEqual(BOTTOM_RIGHT);
            expect(announcer()).toBeEmptyDOMElement();
        });

        test.each([
            ['a quick release throws the view toward the drag', 30, 'bottom-left'],
            ['a pause before letting go drops the throw', 400, 'bottom-right'],
        ])('%s', (_, releaseAt, corner) => {
            renderSelfView();

            // Ends right of centre, so only the leftward throw can carry it to the left corner.
            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 800, 500, 10);
            pointer('pointerMove', 700, 500, 20);
            pointer('pointerUp', 700, 500, releaseAt);

            expect(tile()).toHaveAttribute('data-corner', corner);
        });

        test('does not throw the view when the events share a timestamp', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 5);
            pointer('pointerMove', 700, 500, 5);
            pointer('pointerUp', 700, 500, 5);

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
        });

        test('a cancelled pointer puts the view back in its corner', async () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 100, 50, 50);
            await expectOffset({x: 0, y: 22});
            pointer('pointerCancel', 100, 50, 60);

            await expectOffset(BOTTOM_RIGHT);
            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            expect(announcer()).toBeEmptyDOMElement();

            // The drag is over, so later moves do nothing.
            pointer('pointerMove', 100, 50, 70);
            await nextFrame();
            expect(offset()).toEqual(BOTTOM_RIGHT);
        });

        test('a cancelled second pointer leaves the drag going', async () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            const otherPointerCancel = new MouseEvent('pointercancel', {bubbles: true});
            Object.defineProperties(otherPointerCancel, {pointerId: {value: 2}, isPrimary: {value: false}});
            act(() => {
                tile().dispatchEvent(otherPointerCancel);
            });

            expect(tile()).toHaveClass('SelfView__tile--dragging');
            pointer('pointerMove', 100, 50, 100);
            pointer('pointerUp', 100, 50, 110);
            expect(tile()).toHaveAttribute('data-corner', 'top-left');
        });

        test('keeps the drag with the first pointer when a second one goes down', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            const otherPointerDown = new MouseEvent('pointerdown', {bubbles: true, clientX: 500, clientY: 300, button: 0});
            Object.defineProperties(otherPointerDown, {pointerId: {value: 2}, isPrimary: {value: true}, timeStamp: {value: 20}});
            act(() => {
                tile().dispatchEvent(otherPointerDown);
            });
            pointer('pointerMove', 100, 50, 50);
            pointer('pointerUp', 100, 50, 60);

            expect(tile()).toHaveAttribute('data-corner', 'top-left');
            expect(tile()).not.toHaveClass('SelfView__tile--dragging');
        });

        test('ignores arrow keys during a drag, so a cancelled drag saves nothing', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            fireEvent.keyDown(tile(), {key: 'ArrowLeft'});
            pointer('pointerCancel', 600, 300, 60);

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            expect(callData().selfView?.corner).toBeUndefined();
            expect(announcer()).toBeEmptyDOMElement();
        });

        test('ignores a move from the options menu during a drag', () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            fireEvent.click(screen.getByRole('button', {name: 'Self view options'}));
            fireEvent.click(screen.getByRole('menuitem', {name: 'Move self view'}));
            fireEvent.click(screen.getByRole('menuitemradio', {name: 'Top left'}));
            pointer('pointerCancel', 600, 300, 60);

            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');
            expect(callData().selfView?.corner).toBeUndefined();
        });

        test('drops a drag whose view is hidden, without moving it, so the view shown again follows the stage', async () => {
            renderSelfView();

            pointer('pointerDown', 900, 500, 1);
            pointer('pointerMove', 600, 300, 50);
            fireEvent.click(screen.getByRole('button', {name: 'Self view options'}));
            fireEvent.click(screen.getByRole('menuitem', {name: 'Hide self view'}));
            fireEvent.click(screen.getByRole('button', {name: 'Show self view'}));

            expect(tile()).not.toHaveClass('SelfView__tile--dragging');
            expect(tile()).toHaveAttribute('data-corner', 'bottom-right');

            stage = {width: 800, height: 500};
            resize();
            await expectOffset({x: 584, y: 372});
        });

        test('captures the pointer during a drag and releases it after', () => {
            const captured = new Set<number>();
            const setPointerCapture = jest.fn((id: number) => captured.add(id));
            const releasePointerCapture = jest.fn((id: number) => captured.delete(id));
            Object.assign(HTMLElement.prototype, {
                setPointerCapture,
                releasePointerCapture,
                hasPointerCapture: (id: number) => captured.has(id),
            });
            try {
                renderSelfView();

                pointer('pointerDown', 900, 500, 1);
                expect(setPointerCapture).toHaveBeenCalledWith(1);

                pointer('pointerMove', 100, 50, 50);
                pointer('pointerUp', 100, 50, 60);
                expect(releasePointerCapture).toHaveBeenCalledWith(1);
                expect(captured.size).toBe(0);
            } finally {
                ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'].forEach((name) => Reflect.deleteProperty(HTMLElement.prototype, name));
            }
        });

        describe('when the stage resizes', () => {
            test('keeps the view in its corner', async () => {
                renderSelfView();

                stage = {width: 800, height: 500};
                resize();

                await expectOffset({x: 584, y: 372});
            });

            test('leaves the view alone while it is being dragged', async () => {
                renderSelfView();

                pointer('pointerDown', 900, 500, 1);
                pointer('pointerMove', 600, 300, 50);
                await expectOffset({x: 484, y: 272});
                resize();
                await nextFrame();

                expect(offset()).toEqual({x: 484, y: 272});
            });

            test('springs on to the moved corner instead of jumping when it resizes mid-spring', () => withAnimations(async () => {
                renderSelfView();

                // A slow drag up, so the view settles into the top right without a throw.
                pointer('pointerDown', 900, 500, 1);
                pointer('pointerMove', 900, 100, 50);
                pointer('pointerUp', 900, 100, 200);
                stage = {width: 800, height: 500};
                resize();
                await nextFrame();

                expect(offset().x).toBeGreaterThan(584);
                await waitFor(() => expect(offset()).toEqual({x: 584, y: 16}), {timeout: 2000});
            }));

            test('stops observing when unmounted', () => {
                const {unmount} = renderSelfView();

                unmount();

                expect(disconnect).toHaveBeenCalled();
            });
        });
    });
});
