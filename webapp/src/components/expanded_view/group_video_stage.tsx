// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './dm_video_stage.scss';

import classNames from 'classnames';
import {domAnimation, LazyMotion, m} from 'motion/react';
import React, {useEffect, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import {useScreenShareTrack} from 'src/components/use_screen_share_track';
import VideoTile from 'src/components/video_tile';
import type {VideoTileSize} from 'src/components/video_tile/video_tile';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';

import FilmstripPagerButtons from './filmstrip_pager';
import {getGroupArrangement, GroupArrangement, groupArrangementKey, groupStageRects} from './group_stage_layout';
import {useFeaturedSession, useStableOrder} from './group_stage_order';
import SharePanel from './share_panel';
import type {CallView} from './stage_layout';
import type {StageRect} from './stage_motion';
import TileHostMenu from './tile_host_menu';
import {useRectMotion} from './use_rect_motion';
import {useStageSize} from './use_stage_size';

type Props = {
    selfSessionID: string;
    sessionIDs: string[];
    view: CallView;
    callID: string;
    callHostID: string;
    onParticipantRemove: (sessionID: string, userID: string) => void;
};

const stripTileSize = (arrangement: GroupArrangement): VideoTileSize => {
    if (arrangement.kind === 'grid' || (arrangement.kind === 'share' && arrangement.largeTiles)) {
        return 'large';
    }
    return 'small';
};

// The call stage for group message and channel calls. Only the tiles on the current page are rendered,
// so the cameras on other pages aren't received.
export default function GroupVideoStage({selfSessionID, sessionIDs, view, callID, callHostID, onParticipantRemove}: Props) {
    const {formatMessage} = useIntl();
    const share = useScreenShareTrack();
    const sessions = useSelector(sessionsInCurrentCallMap);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const stageSize = useStageSize(stageRef);
    const order = useStableOrder(sessionIDs, selfSessionID);
    const featuredID = useFeaturedSession(order, selfSessionID);
    const arrangement = getGroupArrangement(view, Boolean(share));
    const arrangementKey = groupArrangementKey(arrangement);

    // The page belongs to the layout it was picked in: a new view or a share starts back on the first page.
    const [paging, setPaging] = useState({arrangementKey, page: 0});
    const page = paging.arrangementKey === arrangementKey ? paging.page : 0;
    const setPage = (next: number) => setPaging({arrangementKey, page: next});
    const rects = stageSize ? groupStageRects(stageSize, arrangement, order, arrangement.kind === 'focus' ? featuredID : null, page) : null;
    const pager = rects?.pager ?? null;
    const shownPage = pager?.page ?? 0;
    const key = pager ? `${arrangementKey}:page${pager.page}` : arrangementKey;

    // People leaving can take the page away; follow the layout back to the last one.
    useEffect(() => {
        if (page !== shownPage) {
            setPaging({arrangementKey, page: shownPage});
        }
    }, [arrangementKey, page, shownPage]);

    const placed: Array<{sessionID: string; rect: StageRect; featured: boolean}> = [];
    if (rects?.featured && featuredID) {
        placed.push({sessionID: featuredID, rect: rects.featured, featured: true});
    }
    for (const sessionID of rects?.onPage ?? []) {
        placed.push({sessionID, rect: rects!.tiles[sessionID], featured: false});
    }

    return (
        <LazyMotion
            features={domAnimation}
            strict={true}
        >
            <div
                ref={stageRef}
                className={classNames('DMVideoStage', 'GroupVideoStage', {'DMVideoStage--measured': Boolean(stageSize)})}
                data-testid='calls-group-video-stage'
                data-arrangement={arrangement.kind}
                role='region'
                aria-label={formatMessage({defaultMessage: 'Call stage'})}
            >
                {placed.map(({sessionID, rect, featured}) => (
                    <GroupStageTile
                        key={sessionID}
                        sessionID={sessionID}
                        rect={rect}
                        layoutKey={key}
                        featured={featured}
                        size={featured ? 'stage' : stripTileSize(arrangement)}
                        isSelf={sessionID === selfSessionID}
                        isHost={Boolean(sessions?.[sessionID]) && sessions?.[sessionID]?.user_id === callHostID}
                        callID={callID}
                        callHostID={callHostID}
                        onRemove={onParticipantRemove}
                    />
                ))}
                {share && arrangement.kind === 'share' &&
                <SharePanel
                    share={share}
                    rect={rects?.share ?? null}
                    layoutKey={key}
                />
                }
                {pager &&
                <FilmstripPagerButtons
                    pager={pager}
                    vertical={arrangement.kind !== 'grid' && arrangement.strip === 'side'}
                    onPageChange={setPage}
                />
                }
            </div>
        </LazyMotion>
    );
}

type TileProps = {
    sessionID: string;
    rect: StageRect;
    layoutKey: string;
    featured: boolean;
    size: VideoTileSize;
    isSelf: boolean;
    isHost: boolean;
    callID: string;
    callHostID: string;
    onRemove: (sessionID: string, userID: string) => void;
};

function GroupStageTile({sessionID, rect, layoutKey, featured, size, isSelf, isHost, callID, callHostID, onRemove}: TileProps) {
    const {x, y, width, height} = useRectMotion(rect, layoutKey);

    return (
        <m.div
            className='DMVideoStage__tile'
            style={{x, y, width, height}}
            data-testid='calls-group-stage-tile'
            data-session-id={sessionID}
            data-featured={String(featured)}
        >
            <TileHostMenu
                callID={callID}
                callHostID={callHostID}
                sessionID={sessionID}
                isSelf={isSelf}
                onRemove={onRemove}
            >
                <div className='StageTile'>
                    <VideoTile
                        sessionID={sessionID}
                        size={size}
                        isSelf={isSelf}
                        isHost={isHost}
                    />
                </div>
            </TileHostMenu>
        </m.div>
    );
}
