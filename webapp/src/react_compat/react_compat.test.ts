// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable @typescript-eslint/no-var-requires */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const w = window as any;

const bundledJSX = {bundled: 'jsx'};
const bundledJSXDev = {bundled: 'jsx-dev'};
const bundledClient = {bundled: 'client'};

const bundledFactories = {
    'react-jsx-runtime-bundled': jest.fn(() => bundledJSX),
    'react-jsx-dev-runtime-bundled': jest.fn(() => bundledJSXDev),
    'react-dom-client-bundled': jest.fn(() => bundledClient),
};

describe('react_compat shims', () => {
    beforeEach(() => {
        jest.resetModules();
        Object.entries(bundledFactories).forEach(([name, factory]) => {
            jest.doMock(name, factory, {virtual: true});
        });
        delete w.ReactJSXRuntime;
        delete w.ReactJSXDevRuntime;
        delete w.React;
        delete w.ReactDOM;
    });

    afterEach(() => {
        delete w.ReactJSXRuntime;
        delete w.ReactJSXDevRuntime;
        delete w.React;
        delete w.ReactDOM;
    });

    describe.each([
        ['jsx_runtime', 'ReactJSXRuntime', 'react-jsx-runtime-bundled', bundledJSX],
        ['jsx_dev_runtime', 'ReactJSXDevRuntime', 'react-jsx-dev-runtime-bundled', bundledJSXDev],
    ])('%s', (file, global, bundledName, bundled) => {
        it('uses the host runtime without evaluating the bundled one', () => {
            const host = {host: true};
            w[global] = host;
            expect(require(`./${file}`)).toBe(host);
            expect(bundledFactories[bundledName as keyof typeof bundledFactories]).not.toHaveBeenCalled();
        });

        it('falls back to the bundled runtime when the host has none', () => {
            expect(require(`./${file}`)).toBe(bundled);
        });
    });

    describe('react_dom_client', () => {
        it('uses the host ReactDOM on React 19', () => {
            const host = {createRoot: jest.fn()};
            w.React = {version: '19.2.8'};
            w.ReactDOM = host;
            expect(require('./react_dom_client')).toBe(host);
            expect(bundledFactories['react-dom-client-bundled']).not.toHaveBeenCalled();
        });

        it('uses the bundled react-dom/client on React 18', () => {
            w.React = {version: '18.2.0'};
            w.ReactDOM = {};
            expect(require('./react_dom_client')).toBe(bundledClient);
        });

        it('uses the bundled react-dom/client when the version is unknown', () => {
            expect(require('./react_dom_client')).toBe(bundledClient);
        });
    });
});
