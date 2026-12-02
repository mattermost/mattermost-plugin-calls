// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

const config = {
    presets: [
        ['@babel/preset-env', {
            targets: {
                chrome: 66,
                firefox: 60,
                edge: 42,
                safari: 12,
            },
            modules: false,
            debug: false,
        }],
        '@babel/preset-react',
        ['@babel/typescript', {
            allExtensions: true,
            isTSX: true,
            allowDeclareFields: true,
        }],
    ],
    plugins: [
        ['polyfill-corejs3', {
            method: 'usage-global',
            version: '3.51',
            shippedProposals: true,
        }],
        'babel-plugin-typescript-to-proptypes',
        [
            'babel-plugin-styled-components',
            {
                ssr: false,
                fileName: false,
            },
        ],
        [
            'formatjs',
            {
                idInterpolationPattern: '[sha512:contenthash:base64:6]',
                ast: true,
            },
        ],
    ],
};

// Jest needs module transformation
config.env = {
    test: {
        presets: config.presets,
        plugins: config.plugins,
    },
};
config.env.test.presets[0][1].modules = 'auto';

module.exports = config;

