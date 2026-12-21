// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/db"
	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestCallStateGetClientState(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		var cs callState
		var css CallStateClient
		css.Sessions = []UserStateClient{}
		require.Equal(t, &css, cs.getClientState("botID", "userID"))
	})

	t.Run("non-nil", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:       "test",
				StartAt:  100,
				ThreadID: "threadID",
				OwnerID:  "ownerID",
				Props: public.CallProps{
					Hosts:                  []string{"hostID"},
					ScreenSharingSessionID: "sessionA",
				},
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
			},
		}
		ccs := CallStateClient{
			ID:      cs.ID,
			StartAt: cs.StartAt,
			Sessions: []UserStateClient{
				{
					SessionID: "sessionA",
					UserID:    "userA",
				},
			},
			ThreadID:               cs.ThreadID,
			ScreenSharingSessionID: cs.Props.ScreenSharingSessionID,
			OwnerID:                cs.OwnerID,
			HostID:                 cs.Props.Hosts[0],
		}

		require.Equal(t, &ccs, cs.getClientState("botID", "userID"))
	})

	t.Run("phone call", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
				Props: public.CallProps{
					Type:          callTypePhone,
					PhoneNumber:   "+14155551234",
					DisplayNumber: "415-555-1234",
					DisplayLabel:  "DSN",
					TargetUserID:  "targetID",
				},
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
				"sipSID": {
					ID:               "sipSID",
					UserID:           "sip:+14155551234",
					JoinAt:           1100,
					ConfirmedAt:      1,
					IsSIPParticipant: true,
				},
			},
		}

		actual := cs.getClientState("botID", "userA")
		require.Equal(t, callTypePhone, actual.Type)
		require.Equal(t, "+14155551234", actual.PhoneNumber)
		require.Equal(t, "415-555-1234", actual.DisplayNumber)
		require.Equal(t, "DSN", actual.DisplayLabel)
		require.Equal(t, "targetID", actual.TargetUserID)
		require.ElementsMatch(t, []UserStateClient{
			{SessionID: "sessionA", UserID: "userA"},
			{SessionID: "sipSID", UserID: "sip:+14155551234", IsSIPParticipant: true},
		}, actual.Sessions)
	})

	t.Run("ignore botID", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
				"botSessionID": {
					ID:          "botSessionID",
					UserID:      "botID",
					JoinAt:      1200,
					ConfirmedAt: 1,
				},
			},
		}

		ccs := CallStateClient{
			ID:      "test",
			StartAt: 100,
			Sessions: []UserStateClient{
				{
					SessionID: "sessionA",
					UserID:    "userA",
				},
			},
		}

		require.Equal(t, &ccs, cs.getClientState("botID", "userID"))
	})

	t.Run("multiple sessions per user", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
				"sessionB": {
					ID:          "sessionB",
					UserID:      "userA",
					JoinAt:      1100,
					ConfirmedAt: 1,
				},
				"sessionC": {
					ID:          "sessionC",
					UserID:      "userB",
					JoinAt:      1200,
					ConfirmedAt: 1,
				},
			},
		}

		ccs := CallStateClient{
			Sessions: []UserStateClient{
				{
					SessionID: "sessionA",
					UserID:    "userA",
				},
				{
					SessionID: "sessionB",
					UserID:    "userA",
				},
				{
					SessionID: "sessionC",
					UserID:    "userB",
				},
			},
		}

		actualCS := cs.getClientState("botID", "")

		require.ElementsMatch(t, ccs.Sessions, actualCS.Sessions)
	})

	t.Run("excludes unconfirmed sessions", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{ID: "test"},
			sessions: map[string]*public.CallSession{
				"confirmed": {ID: "confirmed", UserID: "userA", JoinAt: 1000, ConfirmedAt: 1010},
				"pending":   {ID: "pending", UserID: "userA", JoinAt: 1100},
			},
		}

		actual := cs.getClientState("botID", "userA")
		require.Equal(t, []UserStateClient{{SessionID: "confirmed", UserID: "userA"}}, actual.Sessions)
	})
}

func TestCallStateGetHostID(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		var cs callState
		require.Empty(t, cs.getHostID("botID"))
	})

	t.Run("single user", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
			},
		}

		require.Equal(t, "userA", cs.getHostID("botID"))
	})

	t.Run("multiple users", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
				"sessionB": {
					ID:     "sessionB",
					UserID: "userB",
					JoinAt: 800,
				},
				"sessionC": {
					ID:     "sessionC",
					UserID: "userC",
					JoinAt: 1100,
				},
			},
		}

		// userA is the only confirmed session, so it wins over the earlier-joined
		// but unconfirmed userB/userC (confirmed is the top-priority tier in
		// isBetterHostCandidate).
		require.Equal(t, "userA", cs.getHostID("botID"))
	})

	t.Run("skip botID", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
			},
			sessions: map[string]*public.CallSession{
				"botSessionID": {
					ID:     "botSessionID",
					UserID: "botID",
					JoinAt: 800,
				},
				"sessionA": {
					ID:          "sessionA",
					UserID:      "userA",
					JoinAt:      1000,
					ConfirmedAt: 1,
				},
				"sessionB": {
					ID:     "sessionB",
					UserID: "userB",
					JoinAt: 1100,
				},
				"sessionC": {
					ID:     "sessionC",
					UserID: "userC",
					JoinAt: 1200,
				},
			},
		}

		require.Equal(t, "userA", cs.getHostID("botID"))
	})

	t.Run("returns existing host", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:      "test",
				StartAt: 100,
				Props: public.CallProps{
					Hosts: []string{"userE"},
				},
			},
			sessions: map[string]*public.CallSession{
				"sessionA": {
					UserID: "userA",
					JoinAt: 1000,
				},
				"sessionB": {
					UserID: "userB",
					JoinAt: 800,
				},
				"sessionC": {
					UserID: "userC",
					JoinAt: 1100,
				},
				"sessionD": {
					UserID: "userD",
					JoinAt: 700,
				},
				"sessionE": {
					UserID: "userE",
					JoinAt: 1500,
				},
			},
		}

		require.Equal(t, "userE", cs.getHostID("botID"))
	})
}

func TestCallStateGetHostIDUnconfirmed(t *testing.T) {
	sess := func(userID string, joinAt, confirmedAt int64, sip bool) *public.CallSession {
		return &public.CallSession{ID: "s_" + userID, UserID: userID, JoinAt: joinAt, ConfirmedAt: confirmedAt, IsSIPParticipant: sip}
	}
	build := func(props public.CallProps, sessions ...*public.CallSession) *callState {
		cs := &callState{Call: public.Call{Props: props}, sessions: map[string]*public.CallSession{}}
		for _, s := range sessions {
			cs.sessions[s.ID] = s
		}
		return cs
	}

	t.Run("only unconfirmed first joiner is host", func(t *testing.T) {
		cs := build(public.CallProps{}, sess("userA", 1000, 0, false), sess("userB", 2000, 0, false))
		require.Equal(t, "userA", cs.getHostID("botID"))
	})

	t.Run("unconfirmed host yields to confirmed user", func(t *testing.T) {
		cs := build(public.CallProps{Hosts: []string{"userA"}},
			sess("userA", 1000, 0, false), sess("userB", 2000, 2100, false))
		require.Equal(t, "userB", cs.getHostID("botID"))
	})

	t.Run("confirmed non-SIP beats earlier unconfirmed and SIP", func(t *testing.T) {
		cs := build(public.CallProps{},
			sess("userA", 1000, 0, false), sess("+1415", 1500, 1600, true), sess("userC", 3000, 3100, false))
		require.Equal(t, "userC", cs.getHostID("botID"))
	})

	t.Run("confirmed host is kept when former pending host confirms later", func(t *testing.T) {
		cs := build(public.CallProps{Hosts: []string{"userB"}},
			sess("userA", 1000, 4000, false), sess("userB", 2000, 2100, false))
		require.Equal(t, "userB", cs.getHostID("botID"))
	})

	t.Run("bot confirmation does not count", func(t *testing.T) {
		cs := build(public.CallProps{Hosts: []string{"userA"}},
			sess("userA", 1000, 0, false), sess("botID", 500, 600, false))
		require.Equal(t, "userA", cs.getHostID("botID"))
	})

	t.Run("pending locked host is skipped", func(t *testing.T) {
		cs := build(public.CallProps{HostLockedUserID: "userA", Hosts: []string{"userA"}},
			sess("userA", 1000, 0, false), sess("userB", 2000, 2100, false))
		require.Equal(t, "userB", cs.getHostID("botID"))
	})

	t.Run("confirmed locked host is kept", func(t *testing.T) {
		cs := build(public.CallProps{HostLockedUserID: "userA", Hosts: []string{"userA"}},
			sess("userA", 3000, 3100, false), sess("userB", 2000, 2100, false))
		require.Equal(t, "userA", cs.getHostID("botID"))
	})
}

func TestGetClientStateFromCallJob(t *testing.T) {
	t.Run("nil", func(t *testing.T) {
		var job *public.CallJob
		require.Empty(t, getClientStateFromCallJob(job))
	})

	t.Run("non-nil", func(t *testing.T) {
		job := &public.CallJob{
			ID:        "recID",
			CreatorID: "creatorID",
			InitAt:    100,
			StartAt:   200,
			EndAt:     300,
		}

		recState := &JobStateClient{
			InitAt:  100,
			StartAt: 200,
			EndAt:   300,
		}

		require.Equal(t, recState, getClientStateFromCallJob(job))
	})
}

func samePointer(t testing.TB, a, b interface{}) bool {
	t.Helper()
	return reflect.ValueOf(a).Pointer() == reflect.ValueOf(b).Pointer()
}

func TestCallStateClone(t *testing.T) {
	t.Run("nil", func(t *testing.T) {
		var cs *callState
		csCopy := cs.Clone()
		require.Nil(t, csCopy)
	})

	t.Run("empty", func(t *testing.T) {
		cs := new(callState)
		csCopy := cs.Clone()
		require.Equal(t, cs, csCopy)
	})

	t.Run("full", func(t *testing.T) {
		cs := &callState{
			Call: public.Call{
				ID:           model.NewId(),
				ChannelID:    model.NewId(),
				StartAt:      time.Now().UnixMilli(),
				PostID:       model.NewId(),
				ThreadID:     model.NewId(),
				OwnerID:      model.NewId(),
				Participants: []string{model.NewId(), model.NewId(), model.NewId()},
				Stats: public.CallStats{
					ScreenDuration: 45,
				},
				Props: public.CallProps{
					Hosts:                  []string{model.NewId()},
					ScreenSharingSessionID: model.NewId(),
					DismissedNotification: map[string]bool{
						model.NewId(): true,
						model.NewId(): true,
						model.NewId(): false,
					},
					Participants: map[string]struct{}{
						model.NewId(): {},
						model.NewId(): {},
						model.NewId(): {},
					},
				},
			},
			sessions: map[string]*public.CallSession{
				model.NewId(): {
					ID:     model.NewId(),
					CallID: model.NewId(),
					UserID: model.NewId(),
					JoinAt: time.Now().UnixMilli(),
				},
				model.NewId(): {
					ID:     model.NewId(),
					CallID: model.NewId(),
					UserID: model.NewId(),
					JoinAt: time.Now().UnixMilli(),
				},
				model.NewId(): {
					ID:     model.NewId(),
					CallID: model.NewId(),
					UserID: model.NewId(),
					JoinAt: time.Now().UnixMilli(),
				},
			},
			Recording: &public.CallJob{
				ID:        model.NewId(),
				CallID:    model.NewId(),
				CreatorID: model.NewId(),
				InitAt:    time.Now().UnixMilli(),
				StartAt:   time.Now().UnixMilli(),
				Props: public.CallJobProps{
					JobID:     model.NewId(),
					BotConnID: model.NewId(),
				},
			},
			Transcription: &public.CallJob{
				ID:        model.NewId(),
				CallID:    model.NewId(),
				CreatorID: model.NewId(),
				InitAt:    time.Now().UnixMilli(),
				StartAt:   time.Now().UnixMilli(),
				Props: public.CallJobProps{
					JobID:     model.NewId(),
					BotConnID: model.NewId(),
				},
			},
			LiveCaptions: &public.CallJob{
				ID:        model.NewId(),
				CallID:    model.NewId(),
				CreatorID: model.NewId(),
				InitAt:    time.Now().UnixMilli(),
				StartAt:   time.Now().UnixMilli(),
				Props: public.CallJobProps{
					JobID:     model.NewId(),
					BotConnID: model.NewId(),
				},
			},
		}

		csCopy := cs.Clone()
		require.Equal(t, cs, csCopy)

		require.False(t, samePointer(t, cs.sessions, csCopy.sessions))

		for k := range cs.sessions {
			require.False(t, samePointer(t, cs.sessions[k], csCopy.sessions[k]))
		}
	})
}

func BenchmarkCallStateClone(b *testing.B) {
	cs := &callState{
		Call: public.Call{
			ID:        model.NewId(),
			ChannelID: model.NewId(),
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
			Stats: public.CallStats{
				ScreenDuration: 45,
			},
			Props: public.CallProps{},
		},
		Recording: &public.CallJob{
			ID:        model.NewId(),
			CallID:    model.NewId(),
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli(),
			Props: public.CallJobProps{
				JobID:     model.NewId(),
				BotConnID: model.NewId(),
			},
		},
		Transcription: &public.CallJob{
			ID:        model.NewId(),
			CallID:    model.NewId(),
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli(),
			Props: public.CallJobProps{
				JobID:     model.NewId(),
				BotConnID: model.NewId(),
			},
		},
		LiveCaptions: &public.CallJob{
			ID:        model.NewId(),
			CallID:    model.NewId(),
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli(),
			Props: public.CallJobProps{
				JobID:     model.NewId(),
				BotConnID: model.NewId(),
			},
		},
	}

	m := map[int]*callState{
		0:     cs.Clone(),
		10:    cs.Clone(),
		100:   cs.Clone(),
		1000:  cs.Clone(),
		10000: cs.Clone(),
	}

	for k := range m {
		cs := m[k]
		cs.sessions = make(map[string]*public.CallSession)
		for i := 0; i < k; i++ {
			id := model.NewId()
			cs.sessions[id] = &public.CallSession{
				ID:     id,
				CallID: model.NewId(),
				UserID: model.NewId(),
				JoinAt: time.Now().UnixMilli(),
			}
		}
	}

	b.ResetTimer()
	for k := range m {
		b.Run(fmt.Sprintf("%d sessions", k), func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				cs = m[k]
				csCopy := cs.Clone()
				b.StopTimer()
				require.Equal(b, cs, csCopy)
				require.False(b, samePointer(b, cs, csCopy))
				b.StartTimer()
			}
		})
	}
}

func TestCleanUpState(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		metrics:           mockMetrics,
		callsClusterLocks: map[string]*cluster.Mutex{},
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	t.Run("plugin mode", func(t *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)

		t.Run("no calls", func(t *testing.T) {
			mockAPI.On("LogDebug", "cleaning up calls state",
				"origin", mock.AnythingOfType("string")).Once()

			err := p.cleanUpState()
			require.NoError(t, err)
		})

		t.Run("ongoing calls", func(t *testing.T) {
			defer ResetTestStore(t, p.store)

			channelID := model.NewId()
			postID := model.NewId()
			userID := model.NewId()
			callID := model.NewId()

			call := &public.Call{
				ID:        callID,
				CreateAt:  time.Now().UnixMilli(),
				ChannelID: channelID,
				StartAt:   time.Now().UnixMilli(),
				PostID:    postID,
				ThreadID:  model.NewId(),
				OwnerID:   userID,
			}
			err := p.store.CreateCall(call)
			require.NoError(t, err)

			createPost(t, store, postID, userID, channelID)

			err = p.store.CreateCallSession(&public.CallSession{
				ID:     "connA",
				CallID: callID,
				UserID: "userA",
				JoinAt: time.Now().UnixMilli(),
			})
			require.NoError(t, err)

			mockAPI.On("LogDebug", "cleaning up calls state",
				"origin", mock.AnythingOfType("string")).Once()

			mockAPI.On("LogDebug", "creating cluster mutex for call",
				"origin", mock.AnythingOfType("string"), "channelID", channelID).Once()

			mockAPI.On("LogInfo", "call ended",
				"origin", mock.AnythingOfType("string"),
				"callID", mock.Anything, "channelID", mock.Anything,
				"nodeID", mock.Anything, "reason", mock.Anything,
				"sessionsDeleted", mock.Anything).Once()

			mockAPI.On("LogInfo", "calls audit: call ended",
				"origin", mock.AnythingOfType("string"),
				"event", "call_ended",
				"complete", true,
				"callID", callID,
				"channelID", channelID,
				"participantCount", 0,
				"participantUserIDs", "",
				"participantPhoneNumbers", "").Once()

			mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)

			mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
			mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))

			mockAPI.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()
			mockAPI.On("GetConfig").Return(&model.Config{}, nil).Once()
			mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil)

			err = p.cleanUpState()
			require.NoError(t, err)

			// Verify the call has ended and sessions have been deleted
			calls, err := p.store.GetAllActiveCalls(db.GetCallOpts{})
			require.NoError(t, err)
			require.Empty(t, calls)
			sessions, err := p.store.GetCallSessions(callID, db.GetCallSessionOpts{})
			require.NoError(t, err)
			require.Empty(t, sessions)
		})
	})
}

func TestCallStateGetStatesJoinOrder(t *testing.T) {
	cs := &callState{sessions: map[string]*public.CallSession{}}
	var expected []string
	for i := 0; i < 20; i++ {
		id := fmt.Sprintf("session-%02d", i)
		cs.sessions[id] = &public.CallSession{
			ID:          id,
			UserID:      fmt.Sprintf("user-%02d", i),
			JoinAt:      int64(1000 + i),
			ConfirmedAt: int64(1000 + i),
		}
		expected = append(expected, id)
	}

	// Clients lay tiles out in snapshot order, so it has to be join order every time.
	for range 5 {
		states := cs.getStates("bot-id")
		ids := make([]string, 0, len(states))
		for _, state := range states {
			ids = append(ids, state.SessionID)
		}
		require.Equal(t, expected, ids)
	}
}
