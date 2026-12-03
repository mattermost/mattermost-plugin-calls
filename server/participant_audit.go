// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"sort"
	"strings"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"
)

// Participant attendance auditing (MM-71363).
//
// Durable first-join / last-leave timestamps are written to the calls_v2_participants
// table synchronously on the join/leave lifecycle paths, alongside the existing
// call and session writes, so an acknowledged join/leave always has a persisted
// attendance record: the data survives a crash to the same degree as core call
// state. Writes run under the call lock like the surrounding session writes; they
// are a single indexed upsert/update, so the added cost is marginal next to the
// call and session writes already on these paths.
//
// recordLeaveBackstop closes the one gap a per-leave write can't: if a leave is
// never observed (server crash mid-call, a missed webhook, a failed write), the
// participant would keep LastLeaveAt = 0. Every path that ends a call calls it, so
// the leave is set to the call's end time — the latest moment the participant
// could still have been present. No attendee of an ended call is ever left
// without a leave time.

// nowMillis is a small indirection so lifecycle handlers read a consistent clock.
func nowMillis() int64 {
	return time.Now().UnixMilli()
}

// recordLeaveBackstop stamps a leave time on any participant of the (now ended)
// call that has no recorded leave yet. Non-fatal: a failure is logged, since the
// call is already ending and there is nothing to roll back. Callers must have set
// call.EndAt (via setCallEnded) first.
func (p *Plugin) recordLeaveBackstop(call *public.Call) {
	if call.EndAt == 0 {
		return
	}
	if err := p.store.RecordLeaveForActiveParticipants(call.ID, call.EndAt); err != nil {
		p.LogError("calls audit: failed to backstop participant leaves",
			"callID", call.ID, "err", err.Error())
	}
}

// recordScreenShareBackstop closes any screen-share segment still open on the
// (now ended) call, stamping the call's end time. Same rationale and contract as
// recordLeaveBackstop: non-fatal, and the caller must have set call.EndAt first.
// A sharer still sharing at call end, or a stop event never observed, would
// otherwise leave StopAt = 0 forever.
func (p *Plugin) recordScreenShareBackstop(call *public.Call) {
	if call.EndAt == 0 {
		return
	}
	if err := p.store.RecordStopForActiveScreenShares(call.ID, call.EndAt); err != nil {
		p.LogError("calls audit: failed to backstop screen shares",
			"callID", call.ID, "err", err.Error())
	}
}

// collectCallAttendance gathers everything the "call ended" audit line needs
// while the call lock is held, and returns a closure that writes the line. The
// closure resolves the channel name, which is a network call, and logs; callers
// must run it after releasing the call lock so no network call is made under it.
//
// The attendance list is the union of calls_v2_participants and call.Participants,
// as in the audit report, so a call that started before auditing still lists its
// attendees. Plugin log values are stringified over RPC, so lists are joined into
// comma-separated strings rather than passed as slices.
func (p *Plugin) collectCallAttendance(call *public.Call) func() {
	userIDs := map[string]struct{}{}
	for _, id := range call.Participants {
		userIDs[id] = struct{}{}
	}

	var phoneNumbers []string
	complete := true
	participants, err := p.store.GetParticipantsForCalls([]string{call.ID}, db.GetCallOpts{FromWriter: true})
	if err != nil {
		// Without this lookup the line is missing the participants only the store
		// has (phone numbers, and anyone recorded solely there), so mark it
		// incomplete rather than let a consumer read a short list as the full set.
		complete = false
		p.LogError("calls audit: failed to get participants for ended call",
			"callID", call.ID, "err", err.Error())
	}
	for identity, cp := range participants[call.ID] {
		if cp.IdentityType == public.IdentityTypePhone {
			// These logs reach support packets and log tooling, a far wider
			// audience than the audit report, so the line carries only the last
			// four digits. The full numbers stay in the CSV report.
			phoneNumbers = append(phoneNumbers, maskPhoneNumber(identity))
			continue
		}
		userIDs[identity] = struct{}{}
	}

	sortedUserIDs := mapKeys(userIDs)
	sort.Strings(sortedUserIDs)
	sort.Strings(phoneNumbers)

	// Snapshot the IDs so the returned closure reads nothing from the call once
	// the lock is released.
	callID := call.ID
	channelID := call.ChannelID
	return func() {
		ch := p.resolveChannelName(channelID)
		p.LogInfo("calls audit: call ended",
			"event", "call_ended",
			"complete", complete,
			"callID", callID,
			"channelID", channelID,
			"channelName", ch.name,
			"channelDisplayName", ch.display,
			"participantCount", len(sortedUserIDs)+len(phoneNumbers),
			"participantUserIDs", strings.Join(sortedUserIDs, ","),
			"participantPhoneNumbers", strings.Join(phoneNumbers, ","))
	}
}

// maskPhoneNumber reduces a phone number to its last four digits (e.g.
// "+15551234567" -> "***4567") for logging, keeping enough to cross-reference
// against the full numbers in the audit report without writing PII to logs. A
// number with four or fewer digits is masked entirely, since a tail would
// expose most of it.
func maskPhoneNumber(number string) string {
	digits := make([]rune, 0, len(number))
	for _, r := range number {
		if r >= '0' && r <= '9' {
			digits = append(digits, r)
		}
	}
	if len(digits) <= 4 {
		return "***"
	}
	return "***" + string(digits[len(digits)-4:])
}
