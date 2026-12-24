# Better Auth community helper listing

Proposed title — docs: list the community Last.fm provider

After publishing the package and confirming the repository is public, add this row to the community provider table in [Other Social Providers](https://better-auth.com/docs/authentication/other-social-providers).

```md
| [Last.fm](https://www.last.fm/api/webauth) | `better-auth-lastfm` | [mg6541/better-auth-lastfm](https://github.com/mg6541/better-auth-lastfm) | [@mg6541](https://github.com/mg6541) |
```

## Pull request description

This adds a community helper for Last.fm's web authentication protocol. Its three bridge routes translate Last.fm's token callback into an authorization code for Generic OAuth. The bridge verifies S256 PKCE and authenticates Better Auth with `client_secret_post`. No OAuth scopes are requested.

- [Package and setup](https://github.com/mg6541/better-auth-lastfm#readme) maintained by [@mg6541](https://github.com/mg6541)
- Better Auth 1.7.32 through 1.7.x, tested with 1.7.32
- Last.fm callback at `/callback` under the bridge URL and Better Auth callback at `/api/auth/callback/lastfm`
- [Integration and protocol tests](https://github.com/mg6541/better-auth-lastfm/tree/main/test) and [local example](https://github.com/mg6541/better-auth-lastfm/tree/main/examples/minimal)

The documentation covers identity changes after a username change, profile availability, and handling unverified email addresses.
