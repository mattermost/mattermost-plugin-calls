// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {loudestOther, mergeStableOrder, pickFeatured} from './group_stage_order';

describe('mergeStableOrder', () => {
    test('puts me first, then everyone in the order they arrive', () => {
        expect(mergeStableOrder([], ['b', 'me', 'a'], 'me')).toEqual(['me', 'b', 'a']);
    });

    test('keeps people where they were and adds newcomers at the end', () => {
        expect(mergeStableOrder(['me', 'b', 'a'], ['a', 'c', 'me', 'b'], 'me')).toEqual(['me', 'b', 'a', 'c']);
    });

    test('drops people who left', () => {
        expect(mergeStableOrder(['me', 'b', 'a'], ['me', 'a'], 'me')).toEqual(['me', 'a']);
    });

    test('works before my own session arrives', () => {
        expect(mergeStableOrder([], ['b', 'a'], 'me')).toEqual(['b', 'a']);
    });
});

describe('loudestOther', () => {
    const order = ['me', 'a', 'b', 'c'];

    test.each([
        ['nobody is speaking', [], null],
        ['the loudest is someone else', ['b', 'a'], 'b'],
        ['I am the loudest', ['me', 'c', 'a'], 'c'],
        ['only I am speaking', ['me'], null],
        ['the loudest is not in the call any more', ['gone', 'a'], 'a'],
    ])('when %s', (_, speakers, expected) => {
        expect(loudestOther(speakers, order, 'me')).toBe(expected);
    });
});

describe('pickFeatured', () => {
    const order = ['me', 'a', 'b', 'c'];

    test.each([
        ['features the first other person before anyone speaks', null, 'a'],
        ['features the speaker', 'b', 'b'],
        ['moves on when the speaker leaves', 'gone', 'a'],
        ['never features me while others are in the call', 'me', 'a'],
    ])('%s', (_, speaker, expected) => {
        expect(pickFeatured(speaker, order, 'me')).toBe(expected);
    });

    test('features me when I am alone', () => {
        expect(pickFeatured(null, ['me'], 'me')).toBe('me');
    });

    test('features nobody in an empty call', () => {
        expect(pickFeatured(null, [], 'me')).toBeNull();
    });
});
