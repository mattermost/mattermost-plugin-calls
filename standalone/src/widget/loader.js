// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Bootstrap loader for widget.html.
//
// This script is inlined into widget.html at build time and allowed by a CSP hash (see
// webpack.config.js). It loads the widget bundle(s) listed in its data-src attribute and, if one
// fails to load, retries with a cache-busting query string. That gets around a failed response
// cached by the browser or a CDN, e.g. a 404 from a node that was mid-deploy. If every attempt
// fails, it reports the error to the Desktop app and asks it to close the widget window, rather
// than leaving a blank, always-on-top window behind.
//
// This file is not processed by webpack or babel: keep it dependency-free.

(() => {
    const MAX_RETRIES = 3;
    const RETRY_DELAY_MS = 1000;

    const sources = (document.currentScript?.getAttribute('data-src') || '').split(' ').filter(Boolean);

    // A timestamp makes the URL unique on every attempt, so it can't match a previously cached
    // failure (a plain counter could). The server ignores the query string.
    const withCacheBuster = (src, attempt) => `${src}${src.includes('?') ? '&' : '?'}retry=${Date.now()}-${attempt}`;

    const giveUp = (src) => {
        const errMsg = `failed to load ${src}`;
        const callID = new URLSearchParams(window.location.search).get('call_id') || '';

        // eslint-disable-next-line no-console
        console.error(`calls widget loader: ${errMsg}, closing widget`);

        if (window.desktopAPI?.sendCallsError && window.desktopAPI?.leaveCall) {
            window.desktopAPI.sendCallsError('client-error', callID, errMsg);
            window.desktopAPI.leaveCall();
            return;
        }

        // DEPRECATED: legacy Desktop API (<= 5.6.0)
        window.postMessage({type: 'calls-error', message: {err: 'client-error', callID, errMsg}}, window.location.origin);
        window.postMessage({type: 'calls-leave-call', message: {}}, window.location.origin);
    };

    const load = (index, attempt) => {
        if (index >= sources.length) {
            return;
        }

        const src = sources[index];
        const script = document.createElement('script');

        // Dynamically inserted scripts are async by default: load the bundles in order.
        script.async = false;
        script.src = attempt === 0 ? src : withCacheBuster(src, attempt);

        script.onload = () => load(index + 1, 0);

        // Fires on network errors, non-2xx responses, and responses refused for their MIME type.
        script.onerror = () => {
            script.remove();

            if (attempt < MAX_RETRIES) {
                // eslint-disable-next-line no-console
                console.warn(`calls widget loader: failed to load ${src}, retrying (${attempt + 1}/${MAX_RETRIES})`);
                setTimeout(() => load(index, attempt + 1), RETRY_DELAY_MS * (attempt + 1));
                return;
            }

            giveUp(src);
        };

        document.head.appendChild(script);
    };

    load(0, 0);
})();
