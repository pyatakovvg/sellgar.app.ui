# Next routing

The canonical implementation and usage are documented in [next/README.md](../next/README.md).

The application declares its core Router/Route tree and policies. Next supplies
one catch-all SSR entrypoint via createApplicationPage(). Browser navigation uses the copied
React renderer, NavLink and core NavigateService. No separate Next navigation
service or activity is present.
