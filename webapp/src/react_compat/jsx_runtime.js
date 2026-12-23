// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable @typescript-eslint/no-var-requires, global-require */

// Not transpiled (see webpack.config.js): the bundled runtime must be require()d lazily because
// evaluating it against a React 19 host throws. Mattermost 12+ exposes its own JSX runtime; older
// hosts (React 18) don't, so fall back to the bundled React 18 one.
module.exports = window.ReactJSXRuntime || require('react-jsx-runtime-bundled');
