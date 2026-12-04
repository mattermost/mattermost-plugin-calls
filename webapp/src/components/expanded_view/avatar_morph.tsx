// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './avatar_morph.scss';

import {GlobalState} from '@mattermost/types/store';
import {Client4} from 'mattermost-redux/client';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import {useIsPresent} from 'motion/react';
import React, {createContext, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useSelector} from 'react-redux';
import Avatar from 'src/components/avatar/avatar';

import {prefersReducedMotion} from './self_view/self_view_position';

// When a camera turns on, each avatar slides from the avatar grid to its tile on the stage, then the
// tile grows out from the avatar. When both cameras turn off, the tiles shrink and the avatars slide back.

export const MORPH_STEP_MS = 300;
export const MORPH_FADE_MS = 150;
const MORPH_EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const TILE_RADIUS_PX = 8;

const GRID_AVATAR_ATTR = 'data-calls-morph-avatar';
const TILE_ATTR = 'data-calls-morph-tile';
const TILE_AVATAR_SIZE_ATTR = 'data-calls-morph-size';

type Point = {x: number; y: number};
type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

const centerOf = (box: Box): Point => ({x: box.left + (box.width / 2), y: box.top + (box.height / 2)});

const findGridAvatar = (userID: string) => document.querySelector<HTMLElement>(`[${GRID_AVATAR_ATTR}="${userID}"]`);
const findTile = (userID: string, root: ParentNode = document) => root.querySelector<HTMLElement>(`[${TILE_ATTR}="${userID}"]`);

const canAnimate = (el: Element | null): el is HTMLElement => Boolean(el) && typeof (el as HTMLElement).animate === 'function' && !prefersReducedMotion();

const tileAvatarSize = (tile: HTMLElement) => Number(tile.getAttribute(TILE_AVATAR_SIZE_ATTR)) || 0;

// The grid's marked wrapper holds the avatar, so the avatar itself sets the size.
const gridAvatarBox = (wrapper: HTMLElement) => (wrapper.firstElementChild ?? wrapper).getBoundingClientRect();

// Moves and scales an element whose box is `to` so it covers a `size`-wide avatar centred at `from`.
const transformFrom = (from: Point, size: number, to: Box) => {
    const target = centerOf(to);
    const scale = to.width > 0 ? size / to.width : 1;
    return `translate(${from.x - target.x}px, ${from.y - target.y}px) scale(${scale})`;
};

// An avatar-sized rounded square in the middle of the tile, and the whole tile.
const tileClips = (tile: Box, avatarSize: number) => {
    const insetY = Math.max(0, (tile.height - avatarSize) / 2);
    const insetX = Math.max(0, (tile.width - avatarSize) / 2);
    return {
        square: `inset(${insetY}px ${insetX}px ${insetY}px ${insetX}px round ${avatarSize / 4}px)`,
        full: `inset(0px 0px 0px 0px round ${TILE_RADIUS_PX}px)`,
    };
};

export type GridAvatarMorph = 'fly' | 'fade' | null;

/** A grid avatar that appears while the video stage is leaving slides in from its tile once the tile has
 * shrunk around it. `fade` is for someone with no tile to come from, who fades in with the rest.
 */
export function useGridAvatarMorph(userID: string | undefined, enabled: boolean) {
    const ref = useRef<HTMLDivElement>(null);
    const [morph, setMorph] = useState<GridAvatarMorph>(null);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!enabled || !userID || !canAnimate(el) || !document.querySelector(`[${TILE_ATTR}]`)) {
            return undefined;
        }
        const tile = findTile(userID);
        if (!tile) {
            setMorph('fade');
            const cleared = window.setTimeout(() => setMorph(null), MORPH_STEP_MS + MORPH_FADE_MS);
            return () => window.clearTimeout(cleared);
        }

        // The tile won't move while it shrinks, but the grid only reaches its final size after this
        // effect, so the avatar is hidden and measured a couple of frames later.
        const tileCenter = centerOf(tile.getBoundingClientRect());
        const size = tileAvatarSize(tile);
        const startedAt = performance.now();
        setMorph('fly');
        el.style.visibility = 'hidden';

        let animation: Animation | null = null;
        let second = 0;
        const start = () => {
            const avatarBox = gridAvatarBox(el);
            const elapsed = performance.now() - startedAt;
            el.style.visibility = '';
            animation = el.animate([{transform: transformFrom(tileCenter, size, avatarBox)}, {transform: 'none'}], {
                duration: MORPH_STEP_MS,
                delay: Math.max(0, MORPH_STEP_MS - elapsed),
                easing: MORPH_EASE,
                fill: 'backwards',
            });
            animation.onfinish = () => setMorph(null);
        };
        const first = requestAnimationFrame(() => {
            second = requestAnimationFrame(start);
        });
        return () => {
            cancelAnimationFrame(first);
            cancelAnimationFrame(second);
            animation?.cancel();
            el.style.visibility = '';
        };
    }, []);

    return {ref, morph, attrs: enabled && userID ? {[GRID_AVATAR_ATTR]: userID} : {}};
}

type StagePhase = 'idle' | 'waiting' | 'running';

const StagePhaseContext = createContext<StagePhase>('idle');

/** Marks a stage tile as the place a person's avatar flies to and from. Hidden while the stage waits to
 * start the slide, so the tile doesn't flash at full size first.
 */
export function useMorphTile(userID: string | undefined, avatarSize: number) {
    const phase = useContext(StagePhaseContext);
    if (!userID) {
        return {attrs: {}, style: undefined};
    }
    return {
        attrs: {[TILE_ATTR]: userID, [TILE_AVATAR_SIZE_ATTR]: avatarSize},
        style: phase === 'waiting' ? {opacity: 0} : undefined,
    };
}

type Flight = {
    userID: string;
    from: string;
    left: number;
    top: number;
    size: number;
};

// Where each avatar flies from (its grid spot) and to (the middle of its tile), in stage coordinates.
const measureFlights = (stage: HTMLElement, userIDs: string[]): Flight[] => {
    const stageBox = stage.getBoundingClientRect();
    const flights: Flight[] = [];
    for (const userID of userIDs) {
        const tile = findTile(userID, stage);
        const gridAvatar = findGridAvatar(userID);
        if (!tile || !gridAvatar) {
            continue;
        }
        const size = tileAvatarSize(tile);
        const tileCenter = centerOf(tile.getBoundingClientRect());
        const gridBox = gridAvatarBox(gridAvatar);
        const box: Box = {left: tileCenter.x - (size / 2), top: tileCenter.y - (size / 2), width: size, height: size};
        flights.push({
            userID,
            from: transformFrom(centerOf(gridBox), gridBox.width, box),
            left: box.left - stageBox.left,
            top: box.top - stageBox.top,
            size,
        });
    }
    return flights;
};

type LayerProps = {
    userIDs: string[];

    // The stage has measured itself, so its tiles are in place.
    ready: boolean;
    stageRef: React.RefObject<HTMLElement>;
    children: React.ReactNode;
};

export function AvatarMorphLayer({userIDs, ready, stageRef, children}: LayerProps) {
    const isPresent = useIsPresent();
    const [phase, setPhase] = useState<StagePhase>('idle');
    const [flights, setFlights] = useState<Flight[]>([]);
    const checkedRef = useRef(false);
    const avatarRefs = useRef<Record<string, HTMLDivElement | null>>({});
    const userIDsRef = useRef(userIDs);
    userIDsRef.current = userIDs;

    // Coming from the grid, its avatars are still on screen while it leaves.
    useLayoutEffect(() => {
        if (!ready || checkedRef.current) {
            return;
        }
        checkedRef.current = true;
        if (!prefersReducedMotion() && userIDs.some((id) => findGridAvatar(id))) {
            setPhase('waiting');
        }
    }, [ready]);

    // The tiles take a frame to settle into their measured places, so the slide is aimed after that.
    useEffect(() => {
        const stage = stageRef.current;
        if (phase !== 'waiting' || !stage) {
            return undefined;
        }
        const start = () => {
            const next = measureFlights(stage, userIDsRef.current);
            setFlights(next);
            setPhase(next.length ? 'running' : 'idle');
        };
        let second = 0;
        const first = requestAnimationFrame(() => {
            second = requestAnimationFrame(start);
        });
        return () => {
            cancelAnimationFrame(first);
            cancelAnimationFrame(second);
        };
    }, [phase]);

    useLayoutEffect(() => {
        const stage = stageRef.current;
        if (phase !== 'running' || !stage) {
            return undefined;
        }
        const animations: Animation[] = [];
        const hiddenGridAvatars: HTMLElement[] = [];
        for (const flight of flights) {
            const tile = findTile(flight.userID, stage);
            const avatar = avatarRefs.current[flight.userID];
            if (!tile || !avatar) {
                continue;
            }
            const gridAvatar = findGridAvatar(flight.userID);
            if (gridAvatar) {
                gridAvatar.style.visibility = 'hidden';
                hiddenGridAvatars.push(gridAvatar);
            }
            const clips = tileClips(tile.getBoundingClientRect(), flight.size);
            animations.push(
                avatar.animate([{transform: flight.from}, {transform: 'none'}], {duration: MORPH_STEP_MS, easing: MORPH_EASE, fill: 'backwards'}),
                avatar.animate([{opacity: 1}, {opacity: 0}], {duration: MORPH_FADE_MS, delay: MORPH_STEP_MS * 2, fill: 'forwards'}),
                tile.animate([
                    {opacity: 0, clipPath: clips.square, offset: 0},
                    {opacity: 0, clipPath: clips.square, offset: 0.5},
                    {opacity: 1, clipPath: clips.square, offset: 0.5, easing: MORPH_EASE},
                    {opacity: 1, clipPath: clips.full, offset: 1},
                ], {duration: MORPH_STEP_MS * 2, fill: 'backwards'}),
            );
        }
        const done = window.setTimeout(() => {
            setFlights([]);
            setPhase('idle');
        }, (MORPH_STEP_MS * 2) + MORPH_FADE_MS);
        return () => {
            window.clearTimeout(done);
            animations.forEach((animation) => animation.cancel());
            hiddenGridAvatars.forEach((gridAvatar) => {
                gridAvatar.style.visibility = '';
            });
        };
    }, [phase]);

    // Leaving for the grid: the tiles shrink around the avatars, which the grid then slides into place.
    useLayoutEffect(() => {
        const stage = stageRef.current;
        if (isPresent || !stage) {
            return undefined;
        }
        const animations: Animation[] = [];
        for (const userID of userIDsRef.current) {
            const tile = findTile(userID, stage);
            if (!canAnimate(tile)) {
                continue;
            }

            // The tile is gone by the time the grid's copy of the avatar flies off, so it can't linger behind it.
            const clips = tileClips(tile.getBoundingClientRect(), tileAvatarSize(tile));
            animations.push(tile.animate([
                {clipPath: clips.full, opacity: 1, easing: MORPH_EASE},
                {clipPath: clips.square, opacity: 1, offset: 0.85},
                {clipPath: clips.square, opacity: 0},
            ], {duration: MORPH_STEP_MS, fill: 'forwards'}));
        }
        return () => animations.forEach((animation) => animation.cancel());
    }, [isPresent]);

    return (
        <StagePhaseContext.Provider value={phase}>
            {children}
            {phase === 'running' && flights.map((flight) => (
                <div
                    key={flight.userID}
                    ref={(el) => {
                        avatarRefs.current[flight.userID] = el;
                    }}
                    className='AvatarMorph__avatar'
                    style={{left: flight.left, top: flight.top, width: flight.size, height: flight.size}}
                    aria-hidden='true'
                    data-testid='calls-avatar-morph'
                    data-user-id={flight.userID}
                >
                    <MorphAvatarImage
                        userID={flight.userID}
                        size={flight.size}
                    />
                </div>
            ))}
        </StagePhaseContext.Provider>
    );
}

function MorphAvatarImage({userID, size}: {userID: string; size: number}) {
    const profile = useSelector((state: GlobalState) => getUser(state, userID));
    return (
        <Avatar
            size={size}
            border={false}
            url={Client4.getProfilePictureUrl(userID, profile?.last_picture_update ?? 0)}
            username={profile?.username}
        />
    );
}
