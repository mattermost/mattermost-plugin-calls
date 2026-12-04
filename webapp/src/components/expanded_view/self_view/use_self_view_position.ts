// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {animate, MotionValue, useMotionValue} from 'motion/react';
import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {SelfViewCorner} from 'src/types/types';

import {moveRectValues, pipSelfSize, StageRect} from '../stage_motion';
import {
    clampPosition,
    cornerForArrowKey,
    cornerPosition,
    nearestCorner,
    Point,
    prefersReducedMotion,
    projectPosition,
    Size,
} from './self_view_position';

export type CornerChangeReason = 'drag' | 'keyboard' | 'menu';

type Options = {
    initialCorner: SelfViewCorner;
    onCornerChange: (corner: SelfViewCorner, reason: CornerChangeReason) => void;
    stageSize?: Size | null;
    dockRect?: StageRect | null;
    layoutKey?: string;
};

type DragState = {
    pointerID: number;
    startPointer: Point;
    startPosition: Point;
    startCorner: SelfViewCorner;
    moved: boolean;
    samples: Array<Point & {t: number}>;
};

// Pointer movement under this is a click, not a drag.
const DRAG_THRESHOLD_PX = 4;

// Only the last stretch of a drag sets the release velocity, so a pause before letting go stops the throw.
const VELOCITY_WINDOW_MS = 100;

const SPRING = {type: 'spring', stiffness: 420, damping: 32} as const;

const ZERO: Point = {x: 0, y: 0};

const sizeOf = (el: HTMLElement | null): Size => ({width: el?.clientWidth ?? 0, height: el?.clientHeight ?? 0});

const releaseVelocity = (samples: DragState['samples']): Point => {
    if (samples.length < 2) {
        return ZERO;
    }
    const first = samples[0];
    const last = samples[samples.length - 1];
    const dt = last.t - first.t;
    if (dt <= 0) {
        return ZERO;
    }
    return {x: (last.x - first.x) / dt, y: (last.y - first.y) / dt};
};

const isFromControl = (target: EventTarget) => target instanceof Element && Boolean(target.closest('button, [role="menu"]'));

// Without a velocity, the spring carries on from however fast the view is already moving.
const springTo = (value: MotionValue<number>, target: number, velocity?: number) => {
    animate(value, target, velocity === undefined ? SPRING : {...SPRING, velocity});
};

export function useSelfViewPosition({initialCorner, onCornerChange, stageSize, dockRect, layoutKey}: Options) {
    const [corner, setCorner] = useState(initialCorner);
    const [dragging, setDragging] = useState(false);

    const x = useMotionValue(0);
    const y = useMotionValue(0);
    const width = useMotionValue(0);
    const height = useMotionValue(0);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const tileRef = useRef<HTMLDivElement | null>(null);
    const cornerRef = useRef(initialCorner);
    const dragRef = useRef<DragState | null>(null);
    const hasPositionedRef = useRef(false);
    const prevLayoutKeyRef = useRef<string | undefined>(layoutKey);
    const layoutKeyRef = useRef<string | undefined>(layoutKey);
    layoutKeyRef.current = layoutKey;
    const stageSizeRef = useRef<Size | null>(stageSize ?? null);
    stageSizeRef.current = stageSize ?? null;
    const dockRectRef = useRef<StageRect | null>(dockRect ?? null);
    dockRectRef.current = dockRect ?? null;
    const onCornerChangeRef = useRef(onCornerChange);
    onCornerChangeRef.current = onCornerChange;

    const position = (): Point => ({x: x.get(), y: y.get()});
    const containerSize = (): Size => stageSizeRef.current ?? sizeOf(containerRef.current);
    const floatingTileSize = (): Size => (stageSizeRef.current ? pipSelfSize(stageSizeRef.current) : sizeOf(tileRef.current));

    const targetFor = (target: SelfViewCorner) => cornerPosition(target, containerSize(), floatingTileSize());

    const floatingRectFor = (target: SelfViewCorner): StageRect => {
        const size = floatingTileSize();
        const pos = cornerPosition(target, containerSize(), size);
        return {x: pos.x, y: pos.y, width: size.width, height: size.height};
    };

    const stopMotion = () => {
        x.stop();
        y.stop();
        width.stop();
        height.stop();
    };

    const snap = useCallback(() => {
        const target = targetFor(cornerRef.current);
        x.jump(target.x);
        y.jump(target.y);
    }, []);

    // Velocity is in px per second.
    const settle = (velocity?: Point) => {
        if (prefersReducedMotion()) {
            snap();
            return;
        }
        const target = targetFor(cornerRef.current);
        springTo(x, target.x, velocity?.x);
        springTo(y, target.y, velocity?.y);
    };

    // The size holds still during a drag, so a stage resize mid-drag lands when it ends.
    const settleSize = () => {
        if (!stageSizeRef.current || dockRectRef.current) {
            return;
        }
        const size = floatingTileSize();
        if (prefersReducedMotion()) {
            width.jump(size.width);
            height.jump(size.height);
            return;
        }
        springTo(width, size.width);
        springTo(height, size.height);
    };

    const changeCorner = (next: SelfViewCorner, reason: CornerChangeReason, velocity?: Point) => {
        const changed = next !== cornerRef.current;
        cornerRef.current = next;
        setCorner(next);
        settle(velocity);
        if (changed) {
            onCornerChangeRef.current(next, reason);
        }
    };

    const endDrag = (target: HTMLElement | null) => {
        const drag = dragRef.current;
        if (drag && target?.hasPointerCapture?.(drag.pointerID)) {
            target.releasePointerCapture(drag.pointerID);
        }
        dragRef.current = null;
        setDragging(false);
    };

    const cancelDrag = () => {
        const drag = dragRef.current;
        if (!drag) {
            return;
        }
        endDrag(tileRef.current);
        cornerRef.current = drag.startCorner;
        setCorner(drag.startCorner);
        settleSize();
        settle(ZERO);
    };

    const cancelDragRef = useRef(cancelDrag);
    cancelDragRef.current = cancelDrag;

    useEffect(() => {
        if (!dragging) {
            return undefined;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancelDragRef.current();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [dragging]);

    const settleRef = useRef(settle);
    settleRef.current = settle;

    const managed = Boolean(stageSize);

    useEffect(() => {
        if (managed) {
            return undefined;
        }
        const container = containerRef.current;
        if (!container || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(() => {
            if (dragRef.current) {
                return;
            }
            if (x.isAnimating() || y.isAnimating()) {
                settleRef.current();
            } else {
                snap();
            }
        });
        observer.observe(container);
        return () => observer.disconnect();
    }, [managed, snap]);

    useLayoutEffect(() => {
        if (!stageSize || !tileRef.current) {
            prevLayoutKeyRef.current = layoutKey;
            return;
        }

        const target = dockRect ?? floatingRectFor(cornerRef.current);
        const layoutChanged = hasPositionedRef.current && prevLayoutKeyRef.current !== layoutKey;
        prevLayoutKeyRef.current = layoutKey;

        if (layoutChanged) {
            if (dragRef.current) {
                endDrag(tileRef.current);
            }
            moveRectValues({x, y, width, height}, target, true);
            return;
        }

        if (!dockRect && dragRef.current) {
            return;
        }

        const animating = x.isAnimating() || y.isAnimating() || width.isAnimating() || height.isAnimating();
        if (hasPositionedRef.current && animating) {
            moveRectValues({x, y, width, height}, target, true);
            return;
        }

        moveRectValues({x, y, width, height}, target, false);
        hasPositionedRef.current = true;
    }, [stageSize?.width, stageSize?.height, dockRect?.x, dockRect?.y, dockRect?.width, dockRect?.height, layoutKey]);

    useEffect(() => stopMotion, []);

    // A callback ref, so the view lands in its place whenever it is shown again.
    const setTileElement = useCallback((el: HTMLDivElement | null) => {
        tileRef.current = el;
        if (!el) {
            hasPositionedRef.current = false;
            dragRef.current = null;
            setDragging(false);
            return;
        }
        if (stageSizeRef.current) {
            const target = dockRectRef.current ?? floatingRectFor(cornerRef.current);
            moveRectValues({x, y, width, height}, target, false);
            hasPositionedRef.current = true;
            prevLayoutKeyRef.current = layoutKeyRef.current;
            return;
        }
        snap();
    }, [snap]);

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (dragRef.current || !e.isPrimary || e.button !== 0 || isFromControl(e.target)) {
            return;
        }
        x.stop();
        y.stop();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragRef.current = {
            pointerID: e.pointerId,
            startPointer: {x: e.clientX, y: e.clientY},
            startPosition: position(),
            startCorner: cornerRef.current,
            moved: false,
            samples: [{x: e.clientX, y: e.clientY, t: e.timeStamp}],
        };
        setDragging(true);
    };

    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerID !== e.pointerId) {
            return;
        }
        const dx = e.clientX - drag.startPointer.x;
        const dy = e.clientY - drag.startPointer.y;
        if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
            return;
        }
        drag.moved = true;
        drag.samples = [...drag.samples, {x: e.clientX, y: e.clientY, t: e.timeStamp}]
            .filter((sample) => e.timeStamp - sample.t <= VELOCITY_WINDOW_MS);
        const next = clampPosition({x: drag.startPosition.x + dx, y: drag.startPosition.y + dy}, containerSize(), floatingTileSize());
        x.jump(next.x);
        y.jump(next.y);
    };

    const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerID !== e.pointerId) {
            return;
        }
        endDrag(e.currentTarget);
        settleSize();
        if (!drag.moved) {
            settle();
            return;
        }
        const velocity = releaseVelocity(drag.samples.filter((sample) => e.timeStamp - sample.t <= VELOCITY_WINDOW_MS));
        const projected = projectPosition(position(), velocity);
        changeCorner(nearestCorner(projected, containerSize(), floatingTileSize()), 'drag', {x: velocity.x * 1000, y: velocity.y * 1000});
    };

    const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
        if (dragRef.current?.pointerID === e.pointerId) {
            cancelDrag();
        }
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget || dragRef.current) {
            return;
        }
        const next = cornerForArrowKey(cornerRef.current, e.key);
        if (next) {
            e.preventDefault();
            changeCorner(next, 'keyboard');
        }
    };

    const moveTo = (next: SelfViewCorner) => {
        if (!dragRef.current) {
            changeCorner(next, 'menu');
        }
    };

    return {
        corner,
        dragging,
        containerRef,
        setTileElement,
        tileStyle: managed ? {x, y, width, height} : {x, y},
        moveTo,
        tileHandlers: {onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown},
    };
}
