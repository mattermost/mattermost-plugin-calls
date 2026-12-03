// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"sort"
	"strings"
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

// TestRecordLeaveBackstop is the durability guarantee for leave times: when a call
// ends, every attendee has a non-zero leave time even if their individual leave was
// never recorded (server crash mid-call, a missed webhook, a failed write). The
// backstop stamps the call's end time for anyone still at zero, while leaving a
// precisely-recorded leave untouched.
func TestRecordLeaveBackstop(t *testing.T) {
	store, tearDown := NewTestStore(t)
	defer tearDown()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: &pluginMocks.MockAPI{}},
		store:            store,
	}

	callID := model.NewId()
	left := model.NewId()    // left normally, precise leave recorded
	present := model.NewId() // still in the call when it ended (no leave recorded)

	require.NoError(t, store.RecordParticipantJoin(callID, public.IdentityTypeUser, left, 1000))
	require.NoError(t, store.RecordParticipantJoin(callID, public.IdentityTypeUser, present, 1500))
	require.NoError(t, store.RecordParticipantLeave(callID, public.IdentityTypeUser, left, 4000))

	const endAt = 9000
	p.recordLeaveBackstop(&public.Call{ID: callID, EndAt: endAt})

	got, err := store.GetParticipantsForCalls([]string{callID}, db.GetCallOpts{FromWriter: true})
	require.NoError(t, err)

	// Precise leave is preserved; it must not be overwritten by the backstop.
	require.Equal(t, int64(4000), got[callID][left].LastLeaveAt)
	// The still-present attendee gets the call's end time, not a zero/blank leave.
	require.Equal(t, int64(endAt), got[callID][present].LastLeaveAt)
	// First joins are untouched.
	require.Equal(t, int64(1000), got[callID][left].FirstJoinAt)
	require.Equal(t, int64(1500), got[callID][present].FirstJoinAt)
}

// TestRecordLeaveBackstopNoEnd guards against stamping leaves on a call that has
// not actually ended (EndAt == 0), which would corrupt live attendance.
func TestRecordLeaveBackstopNoEnd(t *testing.T) {
	store, tearDown := NewTestStore(t)
	defer tearDown()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: &pluginMocks.MockAPI{}},
		store:            store,
	}

	callID := model.NewId()
	u1 := model.NewId()
	require.NoError(t, store.RecordParticipantJoin(callID, public.IdentityTypeUser, u1, 1000))

	p.recordLeaveBackstop(&public.Call{ID: callID, EndAt: 0})

	got, err := store.GetParticipantsForCalls([]string{callID}, db.GetCallOpts{FromWriter: true})
	require.NoError(t, err)
	require.Equal(t, int64(0), got[callID][u1].LastLeaveAt, "a live call must not have leaves backstopped")
}

// TestRecordScreenShareBackstop is the durability guarantee for screen-share stop
// times: when a call ends, every share segment has a non-zero stop time even if
// the stop was never recorded (crash mid-share, a missed webhook, or a sharer
// still sharing at call end). A precisely-recorded stop is left untouched.
func TestRecordScreenShareBackstop(t *testing.T) {
	store, tearDown := NewTestStore(t)
	defer tearDown()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: &pluginMocks.MockAPI{}},
		store:            store,
	}

	callID := model.NewId()
	stopped := model.NewId() // stopped sharing normally, precise stop recorded
	open := model.NewId()    // still sharing when the call ended

	stoppedSession := model.NewId()
	openSession := model.NewId()
	require.NoError(t, store.RecordScreenShareStart(callID, stopped, stoppedSession, 1000))
	require.NoError(t, store.RecordScreenShareStart(callID, open, openSession, 1500))
	require.NoError(t, store.RecordScreenShareStop(callID, stoppedSession, 4000))

	const endAt = 9000
	p.recordScreenShareBackstop(&public.Call{ID: callID, EndAt: endAt})

	got, err := store.GetScreenSharesForCalls([]string{callID}, db.GetCallOpts{FromWriter: true})
	require.NoError(t, err)

	byUser := map[string]*public.CallScreenShare{}
	for _, ss := range got[callID] {
		byUser[ss.UserID] = ss
	}
	require.Equal(t, int64(4000), byUser[stopped].StopAt, "precise stop preserved")
	require.Equal(t, int64(endAt), byUser[open].StopAt, "open share gets the call end time")
}

// TestRecordScreenShareBackstopNoEnd guards against closing segments on a call
// that has not actually ended (EndAt == 0).
func TestRecordScreenShareBackstopNoEnd(t *testing.T) {
	store, tearDown := NewTestStore(t)
	defer tearDown()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: &pluginMocks.MockAPI{}},
		store:            store,
	}

	callID := model.NewId()
	require.NoError(t, store.RecordScreenShareStart(callID, model.NewId(), model.NewId(), 1000))

	p.recordScreenShareBackstop(&public.Call{ID: callID, EndAt: 0})

	got, err := store.GetScreenSharesForCalls([]string{callID}, db.GetCallOpts{FromWriter: true})
	require.NoError(t, err)
	require.Equal(t, int64(0), got[callID][0].StopAt, "a live call must not have shares backstopped")
}

func TestLogCallAttendance(t *testing.T) {
	store, tearDown := NewTestStore(t)
	defer tearDown()

	expectLine := func(mockAPI *pluginMocks.MockAPI, call *public.Call, name, display string, userIDs, phoneNumbers []string) {
		sort.Strings(userIDs)
		sort.Strings(phoneNumbers)
		mockAPI.On("LogInfo", "calls audit: call ended",
			"origin", mock.AnythingOfType("string"),
			"event", "call_ended",
			"complete", true,
			"callID", call.ID,
			"channelID", call.ChannelID,
			"channelName", name,
			"channelDisplayName", display,
			"participantCount", len(userIDs)+len(phoneNumbers),
			"participantUserIDs", strings.Join(userIDs, ","),
			"participantPhoneNumbers", strings.Join(phoneNumbers, ",")).Once()
	}

	t.Run("lists users and phone numbers from the participants table and the call", func(t *testing.T) {
		mockAPI := &pluginMocks.MockAPI{}
		defer mockAPI.AssertExpectations(t)
		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}, store: store}

		recorded, legacy := model.NewId(), model.NewId()
		const phone = "+15551234567"
		call := &public.Call{
			ID:           model.NewId(),
			ChannelID:    model.NewId(),
			EndAt:        9000,
			Participants: []string{recorded, legacy},
		}
		require.NoError(t, store.RecordParticipantJoin(call.ID, public.IdentityTypeUser, recorded, 1000))
		require.NoError(t, store.RecordParticipantJoin(call.ID, public.IdentityTypePhone, phone, 1500))

		mockAPI.On("GetChannel", call.ChannelID).Return(&model.Channel{
			Id: call.ChannelID, Name: "town-square", DisplayName: "Town Square", Type: model.ChannelTypeOpen,
		}, nil)
		// The log line carries only the masked number; the full one lives in the CSV.
		expectLine(mockAPI, call, "town-square", "Town Square", []string{recorded, legacy}, []string{"***4567"})

		p.collectCallAttendance(call)()
	})

	t.Run("synthesizes a direct message display name from its members", func(t *testing.T) {
		mockAPI := &pluginMocks.MockAPI{}
		defer mockAPI.AssertExpectations(t)
		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}, store: store}
		p.botID = model.NewId()

		alice, bob := model.NewId(), model.NewId()
		call := &public.Call{ID: model.NewId(), ChannelID: model.NewId(), EndAt: 9000}
		require.NoError(t, store.RecordParticipantJoin(call.ID, public.IdentityTypeUser, alice, 1000))
		require.NoError(t, store.RecordParticipantJoin(call.ID, public.IdentityTypeUser, bob, 1000))

		mockAPI.On("GetChannel", call.ChannelID).Return(&model.Channel{
			Id: call.ChannelID, Name: "a__b", Type: model.ChannelTypeDirect,
		}, nil)
		mockAPI.On("GetUsersInChannel", call.ChannelID, model.ChannelSortByUsername, 0, 100).Return([]*model.User{
			{Id: bob, Username: "bob"},
			{Id: p.botID, Username: "calls"},
			{Id: alice, Username: "alice"},
		}, nil)
		expectLine(mockAPI, call, "a__b", "alice, bob", []string{alice, bob}, nil)

		p.collectCallAttendance(call)()
	})

	t.Run("still logs with a blank display name when the channel can't be fetched", func(t *testing.T) {
		mockAPI := &pluginMocks.MockAPI{}
		defer mockAPI.AssertExpectations(t)
		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}, store: store}

		u1 := model.NewId()
		call := &public.Call{ID: model.NewId(), ChannelID: model.NewId(), EndAt: 9000}
		require.NoError(t, store.RecordParticipantJoin(call.ID, public.IdentityTypeUser, u1, 1000))

		mockAPI.On("GetChannel", call.ChannelID).Return(nil, &model.AppError{Message: "boom"})
		expectLine(mockAPI, call, "", "", []string{u1}, nil)

		p.collectCallAttendance(call)()
	})

	t.Run("marks the line incomplete when the participant lookup fails", func(t *testing.T) {
		mockAPI := &pluginMocks.MockAPI{}
		defer mockAPI.AssertExpectations(t)

		// A closed store makes GetParticipantsForCalls fail, standing in for a
		// line written while the store is down. The in-memory call.Participants
		// still make it into the line, but the store-only data (phone numbers)
		// is lost, so the line must advertise itself as incomplete.
		failing, tearDownFailing := NewTestStore(t)
		require.NoError(t, failing.Close())
		defer tearDownFailing()

		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}, store: failing}

		u1 := model.NewId()
		call := &public.Call{ID: model.NewId(), ChannelID: model.NewId(), EndAt: 9000, Participants: []string{u1}}

		mockAPI.On("GetChannel", call.ChannelID).Return(&model.Channel{
			Id: call.ChannelID, Name: "town-square", DisplayName: "Town Square", Type: model.ChannelTypeOpen,
		}, nil)
		mockAPI.On("LogError", "calls audit: failed to get participants for ended call",
			"origin", mock.AnythingOfType("string"),
			"callID", call.ID,
			"err", mock.AnythingOfType("string")).Once()
		mockAPI.On("LogInfo", "calls audit: call ended",
			"origin", mock.AnythingOfType("string"),
			"event", "call_ended",
			"complete", false,
			"callID", call.ID,
			"channelID", call.ChannelID,
			"channelName", "town-square",
			"channelDisplayName", "Town Square",
			"participantCount", 1,
			"participantUserIDs", u1,
			"participantPhoneNumbers", "").Once()

		p.collectCallAttendance(call)()
	})
}

func TestMaskPhoneNumber(t *testing.T) {
	cases := map[string]string{
		"+15551234567":   "***4567", // full E.164 number keeps only the last four digits
		"5551234567":     "***4567", // no country code, same tail
		"+1 (555) 12-99": "***1299", // separators are ignored, digits counted
		"1234":           "***",     // four or fewer digits would expose the whole thing
		"12":             "***",
		"":               "***",
	}
	for input, want := range cases {
		require.Equal(t, want, maskPhoneNumber(input), "input %q", input)
	}
}
