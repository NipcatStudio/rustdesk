# LunarMaxim Windows connection-manager behavior

This fork starts the Windows connection manager hidden. An already authorized incoming session does not show or focus it. An incoming request that still needs the local user's approval opens it normally. The change does not authorize a session, change authentication, disable LAN discovery, or remove the service tray indicator and its session count. Non-Windows behavior is unchanged.

Before installing an updated build, test both an already authenticated session and a connection that still requires local approval. The former must not raise or flash a window; the latter must visibly request approval and must not grant desktop control before approval. Check that the tray icon still reports an active session and can stop the service. Use the same test after each upstream update that touches the connection manager.

## Desktop controls

The desktop title bar includes inline monitor tabs for switching displays. Check that the selected display follows the session and that narrowing the window keeps toolbar actions accessible.

On supported Windows desktop sessions, **Follow remote mouse capture** defaults to on when the host advertises remote_mouse_capture_v1. Turn it off in the session toolbar to persist the preference for this peer. A local click arms capture. Check release, focus loss, recapture and full-desktop capture across multiple monitors. Unsupported peers retain ordinary mouse behavior.

[Reverse desktop handover](lunarmaxim-reverse-session-takeover.md) remains off by default. Both Windows peers must opt in. The desktop changes are adapted from the LunarMaxim RustDesk fork.
