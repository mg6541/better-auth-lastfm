# Last.fm sign-in

The **Last.fm bridge** connects Last.fm web authentication to Better Auth sign-in.

## Language

**Last.fm bridge**:
The intermediary that translates a Last.fm authorization into a sign-in that Better Auth can complete.

**Bridge base URL**:
The public address under which the **Last.fm bridge** receives authorization, callback and token requests.

**Bridge callback**:
The address where Last.fm returns the browser with a temporary token after the user approves access.
_Avoid_: Callback URL without naming the recipient

**Better Auth callback**:
The registered address where the **Last.fm bridge** returns the browser with an **Authorization code** and the original **Better Auth state**.
_Avoid_: Callback URL without naming the recipient

## One-time authorization

**Better Auth state**:
The value Better Auth uses to associate a returning browser with the sign-in it started.

**Bridge state**:
The single-use reference to a pending sign-in that Last.fm returns to the **Bridge callback** alongside its temporary token.

**Authorization code**:
The single-use credential the **Last.fm bridge** issues to Better Auth after accepting the **Bridge state** and Last.fm token. It has its own expiration period.
