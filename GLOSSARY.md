# Mattermost Calls

Voice and video calls inside Mattermost channels, DMs and GMs. The plugin runs the call; Mattermost core hosts the Start call menu that starts and joins it.

## Call participation

**In call**:
This client is connecting to, waiting for an answer in, or connected to a call in a given channel. Judged from this client's own connection only.
_Avoid_: Joined, active (for the user), ringing (for the caller)

**Session**:
One connection of a user to a call, from any device. A user can have a session in a call without being **In call** on this client, for example when they joined from mobile.
_Avoid_: Participant (when the device matters)

**Participant limit**:
The most **Sessions** a call can hold, set by `MaxCallParticipants`. It counts sessions, as the server does, so a user on two devices counts twice. Code such as `isParticipantLimitReached` keeps the setting's name.
_Avoid_: User limit

**Connecting**:
The part of **In call** before this client's connection is established: starting or joining, not yet connected.
_Avoid_: Loading, pending

**Join**:
This client's attempt to start or join a call, from the user's action until it is connected, fails, the user **Leaves**, or the call ends. Only a failed join is an error; it ends **Connecting** without the client being **In call**.
_Avoid_: Connect (for the user action), call setup

**Incoming call**:
A DM or GM call that is ringing this user, who hasn't joined it yet. The callee is not **In call**.
_Avoid_: Ringing (ambiguous between caller and callee)

**Leave**:
This client ending its own **In call**, whether still **Connecting** or connected.
_Avoid_: Cancel, hang up, disconnect

**Cancel**:
The caller ending a DM or GM call before anyone answers it.
_Avoid_: Leave

**Switch call**:
Leaving the current call and joining a call in another channel in one step, confirmed in the switch call modal.
_Avoid_: Leave and join, call switching

## Entry points

**Start call menu**:
Core's call button in the channel header, DM header and profile popover. It lists the calling services that plugins register, with Start call, Join call, Copy call link and Call settings rows.
_Avoid_: Call button dropdown, header button

**Call link**:
A URL that opens a channel and joins the call in it. It names the channel, never the other user. A DM or GM link goes through the team the copier is viewing, as `/call link` does, so it works for anyone who is a member of that team.
_Avoid_: Join link, invite link

## Screen sharing

**Screen share**:
A participant's screen, window or tab sent to the call. A call has at most one live screen share at a time.
_Avoid_: Presentation, presenting

**Presenter**:
The participant whose screen share is live.
_Avoid_: Screen sharer, sharer

**Screen share audio**:
Sound from the presenter's computer, or from the shared tab, sent to the call alongside a screen share. It is separate from the presenter's microphone.
_Avoid_: System audio, tab audio, sound

**Screen share audio preference**:
The user's standing setting for whether screen share audio is offered at all. When it's off, no screen share carries audio.
_Avoid_: Share sound setting

**Share audio choice**:
The presenter's decision, made while picking what to share, to include screen share audio with that one screen share. It is offered only when the screen share audio preference is on, and is never remembered between screen shares.
_Avoid_: Audio toggle, system audio checkbox

## Speaking

**Speaking**:
A **Session** is speaking from the moment LiveKit hears it until it has been quiet for a short hold, so brief pauses between words don't count as stopping. Muting or leaving the call ends it at once, with no hold. Only the microphone counts: sound from a shared screen never makes anyone speaking. Every speaking cue on every surface (tile rings, participant lists, the widget's top bar, the recording) uses this one rule.
_Avoid_: Voice, voice activity, talking (for the state)

**Featured speaker**:
The one **Session** a call shows as "the speaker", always someone who is **Speaking** when they become it. When the featured speaker stops speaking, the loudest person still speaking takes over at once; while they are still speaking, someone else takes over only after being the loudest for a short while without a break, so coughs and short interjections don't move it. With nobody speaking, it stays with the last featured speaker. The widget's top bar and the recording name the featured speaker only while they are **Speaking**, so they say no one is talking exactly when nobody is, and that can be you. A video stage leaves you out unless you are alone, and keeps showing its featured speaker through silence.
_Avoid_: Active speaker, dominant speaker, loudest speaker
