# Projects for Paseo

A [Paseo](https://github.com/getpaseo/paseo) plugin for handing off a goal instead of a chat. You talk to one coordinator agent. It splits the work into threads, sends each thread to the agent that suits it, and reports back when something is done or needs you.

It is modeled on Projects in the Claude desktop app, and works with every agent provider you have set up in Paseo.

- **One conversation per project.** It carries on in a fresh session when it gets long, and keeps its decisions and full history.
- **Threads are ordinary Paseo agents.** Each one that works on code gets its own Git worktree and branch.
- **Routing across providers.** The coordinator weighs what each agent is good at and how much usage it has left. You can change its notes or pick the agent yourself.
- **Pull requests, shared files, memory and scheduled tasks** for each project.

See [OVERVIEW.md](OVERVIEW.md) for how it all works, where data is stored, and the limits.

## Install

You need Paseo 0.22.4 or newer on the host, and at least one agent provider signed in. To follow pull requests, also sign in to the GitHub CLI (`gh`).

```sh
paseo plugin install git:ArturoKuang/paseo-projects
```

Then open **Projects** in the Paseo sidebar and create one.

Paseo plugins are not sandboxed: this one runs on your host with your user's access, and so do the agents it starts. You choose their permission mode in each project's settings.

## Development

`package.json` links to a local checkout of Paseo at `../../Projects/paseo`. Without one, use the published packages:

```sh
npm pkg set devDependencies.@getpaseo/client=^0.23.2 devDependencies.@getpaseo/plugin=^0.23.2 devDependencies.@getpaseo/protocol=^0.23.2
rm package-lock.json
npm install
```

Then check your changes and load them into Paseo:

```sh
npm run typecheck
npm test
paseo plugin install .
```

After later edits, run `paseo plugin reload projects`.

## License

[MIT](LICENSE)
