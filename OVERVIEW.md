# Projects

Hand off a goal instead of a chat. A project has one conversation with a coordinator agent. It splits the work into threads, sends each thread to the agent that suits it, and reports back when something is done or needs you.

## How it works

- **Create a project** with a name, a goal and optional repositories and files. The coordinator looks over the repository, then suggests first threads and settings.
- **Threads** are ordinary Paseo agents. Each thread that works on code gets its own Git worktree and branch, so threads do not collide. Open one in the side pane to read it, message it, answer its permission requests or stop it.
- **Routing** covers every provider that is ready on the host, along with your agent profiles. The coordinator sees what each agent is good at and how much usage it has left. You can edit those notes, turn agents off, always use one agent, or name an agent in your message.
- **The coordinator** runs on Claude by default. Pick another provider in the project settings, or switch the current conversation from the model picker in its message box.

## What is in a project

- **Threads**, grouped as ready for review, waiting on you, working, landing, idle and resolved. A thread is resolved when its pull request merges, or after a week without activity.
- **Pull requests**: a thread watches its own pull request, and picks up failed checks and comments from people with write access to the repository.
- **Context**: files and folders that every thread can read, and documents that threads share back.
- **Memory**: notes on decisions and preferences that carry over between threads. You can read, edit and delete them.
- **Scheduled tasks**: recurring work that starts a thread on each run, in the host's time zone. A run that is missed while the host is off is skipped.
- **Settings** for instructions, repositories, allowed folders, permissions, notifications and token usage. You can pause, archive or delete a project.

To move an existing chat into a project, open the Command Center in that chat and choose "Move this chat to a project". Type `/send-to-project` in any chat to hand over a message.

## Requirements

- A Paseo build with the `server.paseo` client and the `agent.message.before` hook for plugins.
- At least one agent provider that is signed in on the host.
- The GitHub CLI, signed in, to follow pull requests. Everything else works without it.

## Data and limits

Projects, memory and files are stored in the plugin's data folder on the host. The plugin sends nothing to other services itself. Agents send what they read to their own providers, and `gh` reads pull requests from GitHub.

Threads run on the host, with the permission mode that you choose in the project settings. Deleting a project removes its conversation, threads, memory and files. Branches, pull requests and worktrees with uncommitted changes stay, and so do chats that you moved in.
