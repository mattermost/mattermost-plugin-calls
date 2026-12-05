// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {animate} from 'motion/react';
import {useLayoutEffect, useRef} from 'react';
import {isMac} from 'src/shortcuts';

import {prefersReducedMotion} from './self_view/self_view_position';

const DRAWER_ID = 'sidebar-right';

// Opening starts gently and finishes quickly; closing starts gently and leaves quickly.
export const DRAWER_OPEN_TRANSITION = {duration: 0.3, ease: [0.3, 0, 0.8, 0.15]} as const;
export const DRAWER_CLOSE_TRANSITION = {duration: 0.3, ease: [0.3, 0, 0.8, 0.15]} as const;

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

const slide = (drawer: HTMLElement, toWidth: number, transition: typeof DRAWER_OPEN_TRANSITION) => {
    // Core animates the drawer's width and, on narrow windows, everything; that would fight this.
    drawer.style.transition = 'none';
    drawer.style.overflow = 'hidden';
    drawer.style.minWidth = '0px';
    drawer.style.maxWidth = 'none';
    return animate(drawer, {width: `${toWidth}px`}, transition);
};

const slideIn = (drawer: HTMLElement) => {
    const width = drawer.offsetWidth;
    if (prefersReducedMotion() || !width) {
        return noop;
    }

    drawer.style.width = '0px';
    drawer.style.opacity = '0';
    const controls = slide(drawer, width, DRAWER_OPEN_TRANSITION);
    controls.then(() => fade(drawer, 1)).then(() => resetDrawer(drawer));

    return () => {
        controls.stop();
        resetDrawer(drawer);
    };
};

// The chat panel is rendered by the Mattermost webapp, so it may not exist yet when chat opens.
const slideInWhenPresent = () => {
    const drawer = document.getElementById(DRAWER_ID);
    if (drawer) {
        return slideIn(drawer);
    }

    let stop = noop;
    const observer = new MutationObserver(() => {
        const found = document.getElementById(DRAWER_ID);
        if (found) {
            observer.disconnect();
            stop = slideIn(found);
        }
    });
    observer.observe(document.body, {childList: true, subtree: true});

    return () => {
        observer.disconnect();
        stop();
    };
};

// Core removes the drawer right after it closes, so its styles are left as they end.
export const chatDrawerCloseMotion = async () => {
    const drawer = document.getElementById(DRAWER_ID);
    const width = drawer?.offsetWidth ?? 0;
    if (!drawer || prefersReducedMotion() || !width) {
        return;
    }

    await fade(drawer, 0);
    await slide(drawer, 0, DRAWER_CLOSE_TRANSITION);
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
