// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {animate} from 'motion/react';
import {useLayoutEffect, useRef} from 'react';
import {isMac} from 'src/shortcuts';

import {prefersReducedMotion} from './self_view/self_view_position';

export const DRAWER_ID = 'sidebar-right';

// Starts gently and finishes quickly, whether the drawer is opening or closing.
export const DRAWER_SLIDE_TRANSITION = {duration: 0.3, ease: [0.3, 0, 0.8, 0.15]} as const;

const noop = (): void => undefined;

const resetDrawer = (drawer: HTMLElement) => {
    drawer.style.removeProperty('width');
    drawer.style.removeProperty('min-width');
    drawer.style.removeProperty('max-width');
    drawer.style.removeProperty('opacity');
    drawer.style.removeProperty('overflow');
    drawer.style.removeProperty('transition');
};

// The contents reflow as the width changes, so they stay hidden until the drawer has settled.
const DRAWER_FADE_TRANSITION = {duration: 0.15, ease: 'easeOut'} as const;

const fade = (drawer: HTMLElement, opacity: number) => animate(drawer, {opacity}, DRAWER_FADE_TRANSITION);

// motion never settles an animation another one interrupts, so the close must not wait on it forever.
export const CHAT_DRAWER_CLOSE_TIMEOUT_MS = ((DRAWER_FADE_TRANSITION.duration + DRAWER_SLIDE_TRANSITION.duration) * 1000) + 200;

// Set while the drawer slides in, so a close can take over from wherever it has got to.
let stopOpening: (() => void) | undefined;

const slide = (drawer: HTMLElement, toWidth: number) => {
    // Core animates the drawer's width and, on narrow windows, everything; that would fight this.
    drawer.style.transition = 'none';
    drawer.style.overflow = 'hidden';
    drawer.style.minWidth = '0px';
    drawer.style.maxWidth = 'none';
    return animate(drawer, {width: `${toWidth}px`}, DRAWER_SLIDE_TRANSITION);
};

const slideIn = (drawer: HTMLElement) => {
    const width = drawer.offsetWidth;
    if (prefersReducedMotion() || !width) {
        return noop;
    }

    drawer.style.width = '0px';
    drawer.style.opacity = '0';
    let current = slide(drawer, width);
    let stopped = false;
    const stopMotion = () => {
        stopped = true;
        current.stop();
        if (stopOpening === stopMotion) {
            stopOpening = undefined;
        }
    };
    stopOpening = stopMotion;

    current.then(() => {
        if (stopped) {
            return undefined;
        }
        current = fade(drawer, 1);
        return current.then(() => {
            if (!stopped) {
                stopMotion();
                resetDrawer(drawer);
            }
        });
    });

    return () => {
        stopMotion();
        resetDrawer(drawer);
    };
};

// The chat panel is rendered by the Mattermost webapp, so it may not exist yet when chat opens.
const slideInWhenPresent = () => {
    let stop: typeof noop | undefined;
    const observer = new MutationObserver(() => tryStart());
    const tryStart = () => {
        const drawer = document.getElementById(DRAWER_ID);
        if (drawer) {
            observer.disconnect();
            stop = slideIn(drawer);
        }
    };

    tryStart();
    if (!stop) {
        observer.observe(document.body, {childList: true, subtree: true});
    }

    return () => {
        observer.disconnect();
        stop?.();
    };
};

const slideOut = async (drawer: HTMLElement) => {
    await fade(drawer, 0);
    await slide(drawer, 0);
};

// Core removes the drawer right after it closes, so its styles are left as they end.
export const chatDrawerCloseMotion = async () => {
    stopOpening?.();

    const drawer = document.getElementById(DRAWER_ID);
    const width = drawer?.offsetWidth ?? 0;
    if (!drawer || prefersReducedMotion() || !width) {
        return;
    }

    let timer: number | undefined;
    const timeout = new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, CHAT_DRAWER_CLOSE_TIMEOUT_MS);
    });
    try {
        await Promise.race([slideOut(drawer), timeout]);
    } finally {
        window.clearTimeout(timer);
    }
};

// Core closes the panel from its own X button and from Ctrl/Cmd+. without asking us first.
export const isChatDrawerCloseRequest = (ev: Event) => {
    if (ev instanceof KeyboardEvent) {
        const modifierPressed = isMac() ? ev.metaKey : ev.ctrlKey && !ev.altKey;
        return modifierPressed && !ev.shiftKey && ev.key === '.';
    }
    return ev.target instanceof Element && Boolean(ev.target.closest(`#${DRAWER_ID} #rhsCloseButton`));
};

export function useChatDrawerOpenMotion(open: boolean) {
    const wasOpen = useRef(open);

    useLayoutEffect(() => {
        const opened = open && !wasOpen.current;
        wasOpen.current = open;
        return opened ? slideInWhenPresent() : undefined;
    }, [open]);
}

// Null bridge so ExpandedView (a class) can run useChatDrawerOpenMotion. Delete when that view is a function.
export function TemporaryClassChatDrawerOpenMotion({open}: {open: boolean}) {
    useChatDrawerOpenMotion(open);
    return null;
}
