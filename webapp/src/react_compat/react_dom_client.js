// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable @typescript-eslint/no-var-requires, global-require */

// See jsx_runtime.js. Mattermost 12+ (React 19) serves createRoot/hydrateRoot through the host's
// ReactDOM object. React 18 hosts use the bundled react-dom/client, which wraps the host's react-dom.
var reactVersion = (window.React && window.React.version) || '';
module.exports = Number(reactVersion.split('.')[0]) >= 19 ? window.ReactDOM : require('react-dom-client-bundled');
