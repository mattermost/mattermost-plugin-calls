// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen, waitFor} from '@testing-library/react';
import {AnimatePresence, domAnimation, LazyMotion, m, MotionGlobalConfig} from 'motion/react';
import React, {useRef} from 'react';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';

import {AvatarMorphLayer, MORPH_FADE_MS, MORPH_STEP_MS, useGridAvatarMorph, useMorphTile} from './avatar_morph';

type AnimateCall = {el: HTMLElement; keyframes: Keyframe[]; options: KeyframeAnimationOptions};

const box = (left: number, top: number, width: number, height: number) => ({left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({})}) as DOMRect;

describe('avatar_morph', () => {
    let calls: AnimateCall[];
    const store = mockStore({entities: {users: {profiles: {}}}});
    const boxes = new Map<string, DOMRect>();
    const matchMedia = window.matchMedia;

    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        calls = [];
        boxes.clear();
        HTMLElement.prototype.animate = jest.fn(function animate(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
            calls.push({el: this, keyframes, options});
            return {cancel: jest.fn(), onfinish: null} as unknown as Animation;
        });
        jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
            return boxes.get(this.dataset.testid ?? '') ?? box(0, 0, 0, 0);
        });
    });

    afterEach(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        jest.restoreAllMocks();
        window.matchMedia = matchMedia;
        document.body.innerHTML = '';
    });

    const addElement = (testid: string, attrs: Record<string, string>, rect: DOMRect) => {
        const el = document.createElement('div');
        el.dataset.testid = testid;
        Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
        document.body.appendChild(el);
        boxes.set(testid, rect);
        return el;
    };

    describe('useGridAvatarMorph', () => {
        function GridAvatar({userID, enabled = true}: {userID: string; enabled?: boolean}) {
            const morph = useGridAvatarMorph(userID, enabled);
            return (
                <div
                    ref={morph.ref}
                    data-testid='grid-avatar'
                    data-morph={morph.morph ?? 'none'}
                    {...morph.attrs}
                >
                    <div data-testid='grid-avatar-image'/>
                </div>
            );
        }

        test('does nothing when there is no video stage to come from', () => {
            render(<GridAvatar userID='alice'/>);

            expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'none');
            expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-calls-morph-avatar', 'alice');
            expect(calls).toHaveLength(0);
        });

        test('slides in from the middle of its tile, measured once the grid has settled', async () => {
            addElement('tile', {'data-calls-morph-tile': 'alice', 'data-calls-morph-size': '128'}, box(100, 100, 800, 400));

            // The grid first lays out at its fallback size, then settles a moment later.
            boxes.set('grid-avatar-image', box(424, 224, 48, 48));
            render(<GridAvatar userID='alice'/>);
            boxes.set('grid-avatar-image', box(400, 200, 96, 96));

            const avatar = screen.getByTestId('grid-avatar');
            expect(avatar).toHaveAttribute('data-morph', 'fly');
            expect(avatar.style.visibility).toBe('hidden');
            expect(calls).toHaveLength(0);

            await waitFor(() => expect(calls).toHaveLength(1));
            expect(avatar.style.visibility).toBe('');
            expect(calls[0].keyframes).toEqual([{transform: 'translate(52px, 52px) scale(1.3333333333333333)'}, {transform: 'none'}]);
            expect(calls[0].options).toMatchObject({duration: MORPH_STEP_MS, fill: 'backwards'});
            expect(calls[0].options.delay).toBeLessThanOrEqual(MORPH_STEP_MS);
        });

        test.each([
            ['does not scale an avatar that has no width yet', {'data-calls-morph-size': '128'}, box(400, 200, 0, 0), 'translate(100px, 100px) scale(1)'],
            ['grows from nothing when the tile gives no avatar size', {}, box(400, 200, 96, 96), 'translate(52px, 52px) scale(0)'],
        ])('%s', async (_, sizeAttr, avatarBox, transform) => {
            addElement('tile', {'data-calls-morph-tile': 'alice', ...sizeAttr}, box(100, 100, 800, 400));
            boxes.set('grid-avatar-image', avatarBox);
            render(<GridAvatar userID='alice'/>);

            await waitFor(() => expect(calls).toHaveLength(1));
            expect(calls[0].keyframes).toEqual([{transform}, {transform: 'none'}]);
        });

        test('stops marking the avatar once its slide has finished', async () => {
            addElement('tile', {'data-calls-morph-tile': 'alice', 'data-calls-morph-size': '128'}, box(100, 100, 800, 400));
            boxes.set('grid-avatar-image', box(400, 200, 96, 96));
            render(<GridAvatar userID='alice'/>);
            await waitFor(() => expect(calls).toHaveLength(1));

            const animation = jest.mocked(HTMLElement.prototype.animate).mock.results[0].value as Animation;
            act(() => {
                animation.onfinish?.(new Event('finish') as AnimationPlaybackEvent);
            });

            expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'none');
        });

        test('stops fading once the fade has had time to play', () => {
            jest.useFakeTimers();
            try {
                addElement('tile', {'data-calls-morph-tile': 'bob', 'data-calls-morph-size': '128'}, box(0, 0, 800, 400));
                render(<GridAvatar userID='alice'/>);
                expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'fade');

                act(() => {
                    jest.advanceTimersByTime(MORPH_STEP_MS + MORPH_FADE_MS);
                });

                expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'none');
            } finally {
                jest.useRealTimers();
            }
        });

        test('fades in when the stage has no tile for this person', () => {
            addElement('tile', {'data-calls-morph-tile': 'bob', 'data-calls-morph-size': '128'}, box(0, 0, 800, 400));

            render(<GridAvatar userID='alice'/>);

            expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'fade');
            expect(calls).toHaveLength(0);
        });

        test('stays still when not enabled or under reduced motion', () => {
            addElement('tile', {'data-calls-morph-tile': 'alice', 'data-calls-morph-size': '128'}, box(0, 0, 800, 400));
            const {unmount} = render(
                <GridAvatar
                    userID='alice'
                    enabled={false}
                />,
            );
            expect(screen.getByTestId('grid-avatar')).not.toHaveAttribute('data-calls-morph-avatar');
            unmount();

            window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
            render(<GridAvatar userID='alice'/>);

            expect(screen.getByTestId('grid-avatar')).toHaveAttribute('data-morph', 'none');
            expect(calls).toHaveLength(0);
        });
    });

    describe('AvatarMorphLayer', () => {
        function Tile({userID}: {userID: string}) {
            const morph = useMorphTile(userID, 128);
            return (
                <div
                    data-testid={`tile-${userID}`}
                    style={morph.style}
                    {...morph.attrs}
                />
            );
        }

        function Stage({userIDs, tileIDs = userIDs, ready = true}: {userIDs: string[]; tileIDs?: string[]; ready?: boolean}) {
            const stageRef = useRef<HTMLDivElement>(null);
            return (
                <div
                    ref={stageRef}
                    data-testid='stage'
                >
                    <AvatarMorphLayer
                        userIDs={userIDs}
                        ready={ready}
                        stageRef={stageRef}
                    >
                        {tileIDs.map((id) => (
                            <Tile
                                key={id}
                                userID={id}
                            />
                        ))}
                    </AvatarMorphLayer>
                </div>
            );
        }

        const renderStage = (element: React.ReactElement) => render(
            <Provider store={store}>
                <LazyMotion features={domAnimation}>
                    {element}
                </LazyMotion>
            </Provider>,
        );

        test('opens on the stage without a morph when there was no grid', () => {
            renderStage(<Stage userIDs={['alice']}/>);

            expect(screen.getByTestId('tile-alice')).not.toHaveStyle({opacity: '0'});
            expect(screen.queryByTestId('calls-avatar-morph')).not.toBeInTheDocument();
        });

        test('flies each avatar from the grid to its tile, then grows the tile out of it', async () => {
            const gridAvatar = addElement('grid-alice', {'data-calls-morph-avatar': 'alice'}, box(500, 300, 96, 96));
            boxes.set('stage', box(0, 0, 1000, 600));
            boxes.set('tile-alice', box(0, 0, 1000, 600));

            renderStage(<Stage userIDs={['alice']}/>);

            expect(screen.getByTestId('tile-alice')).toHaveStyle({opacity: '0'});

            const flying = await screen.findByTestId('calls-avatar-morph');
            expect(flying).toHaveAttribute('data-user-id', 'alice');
            expect(flying).toHaveStyle({left: '436px', top: '236px', width: '128px', height: '128px'});
            expect(screen.getByTestId('tile-alice')).not.toHaveStyle({opacity: '0'});
            expect(gridAvatar.style.visibility).toBe('hidden');

            const onAvatar = calls.filter((call) => call.el === flying);
            expect(onAvatar[0].keyframes).toEqual([{transform: 'translate(48px, 48px) scale(0.75)'}, {transform: 'none'}]);
            expect(onAvatar[1].options).toMatchObject({delay: MORPH_STEP_MS * 2, duration: MORPH_FADE_MS});

            const onTile = calls.find((call) => call.el === screen.getByTestId('tile-alice'));
            expect(onTile?.keyframes[0]).toMatchObject({opacity: 0, clipPath: 'inset(236px 436px 236px 436px round 32px)'});
            expect(onTile?.keyframes[3]).toMatchObject({opacity: 1, clipPath: 'inset(0px 0px 0px 0px round 8px)'});

            await waitFor(() => expect(screen.queryByTestId('calls-avatar-morph')).not.toBeInTheDocument(), {timeout: 2000});
        });

        test('shows the grid avatars again when the stage goes away mid-flight', async () => {
            const gridAvatar = addElement('grid-alice', {'data-calls-morph-avatar': 'alice'}, box(500, 300, 96, 96));
            boxes.set('stage', box(0, 0, 1000, 600));
            boxes.set('tile-alice', box(0, 0, 1000, 600));
            const {unmount} = renderStage(<Stage userIDs={['alice']}/>);
            await screen.findByTestId('calls-avatar-morph');
            expect(gridAvatar.style.visibility).toBe('hidden');

            unmount();

            expect(gridAvatar.style.visibility).toBe('');
        });

        test('shows the tiles straight away when no avatar has both a grid spot and a tile to fly to', async () => {
            addElement('grid-bob', {'data-calls-morph-avatar': 'bob'}, box(500, 300, 96, 96));
            boxes.set('stage', box(0, 0, 1000, 600));
            boxes.set('tile-alice', box(0, 0, 1000, 600));

            renderStage(
                <Stage
                    userIDs={['alice', 'bob']}
                    tileIDs={['alice']}
                />,
            );
            expect(screen.getByTestId('tile-alice')).toHaveStyle({opacity: '0'});

            await waitFor(() => expect(screen.getByTestId('tile-alice')).not.toHaveStyle({opacity: '0'}));
            expect(screen.queryByTestId('calls-avatar-morph')).not.toBeInTheDocument();
            expect(calls).toHaveLength(0);
        });

        test('leaves the tiles as they are when the stage leaves under reduced motion', () => {
            boxes.set('tile-alice', box(0, 0, 1000, 600));
            const element = (show: boolean) => (
                <AnimatePresence>
                    {show &&
                        <m.div
                            key='stage'
                            exit={{opacity: 0, transition: {duration: 1}}}
                        >
                            <Stage userIDs={['alice']}/>
                        </m.div>
                    }
                </AnimatePresence>
            );
            const {rerender} = renderStage(element(true));
            window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;

            act(() => {
                rerender(
                    <Provider store={store}>
                        <LazyMotion features={domAnimation}>
                            {element(false)}
                        </LazyMotion>
                    </Provider>,
                );
            });

            expect(calls).toHaveLength(0);
        });

        test('shrinks the tiles back around the avatars when the stage leaves', () => {
            boxes.set('tile-alice', box(0, 0, 1000, 600));
            const element = (show: boolean) => (
                <AnimatePresence>
                    {show &&
                        <m.div
                            key='stage'
                            exit={{opacity: 0, transition: {duration: 1}}}
                        >
                            <Stage userIDs={['alice']}/>
                        </m.div>
                    }
                </AnimatePresence>
            );
            const {rerender} = renderStage(element(true));
            expect(calls).toHaveLength(0);

            act(() => {
                rerender(
                    <Provider store={store}>
                        <LazyMotion features={domAnimation}>
                            {element(false)}
                        </LazyMotion>
                    </Provider>,
                );
            });

            const shrink = calls.find((call) => call.el === screen.queryByTestId('tile-alice'));
            expect(shrink?.keyframes).toEqual([
                expect.objectContaining({clipPath: 'inset(0px 0px 0px 0px round 8px)', opacity: 1}),
                {clipPath: 'inset(236px 436px 236px 436px round 32px)', opacity: 1, offset: 0.85},
                {clipPath: 'inset(236px 436px 236px 436px round 32px)', opacity: 0},
            ]);
            expect(shrink?.options).toMatchObject({duration: MORPH_STEP_MS, fill: 'forwards'});
        });
    });
});
