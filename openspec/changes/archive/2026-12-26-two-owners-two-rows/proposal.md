## Why

Every client has a website, an API and agents. Without a settings file, the finder made one workstream of the things of two clients as soon as they were called alike: a project "Agents" of one client in Plane and the repository `agents` of another one became one row, and so did two threads "Security" of two products. The row of the one client then showed the tasks of the other, and its next step was one of them. With a settings file the groups kept them apart, so it only showed for people who have none.

## What Changes

- The finder knows whose a repository, a project and a thread is, as far as the lists say it: the account of a repository, the account whose repositories name the tasks of a project, and what the person puts before the name of a thread. The person's own account says nothing, since anybody's work can lie in it.
- A name alone brings nothing together that two owners have. What ties two things does: a branch or a pull request that names the task, a thread that works in both, a link in the tracker or in T3, or the person's own word.
- A repository goes to the piece of work that is called like its account before it goes to one that is only called like the repository.
- One task of another owner's that a thread names by the way brings that task, and not the whole project.
- Of two rows with one name, the second one says whose it is, such as "Launch security".
- A task stays in the workstream of the project that the person put it into. "Core: …" at the start of its title only says where in the software the work happens. A thread elsewhere that names the task still brings it there, and a project without a workstream of its own is still shared out by its titles.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what a name alone can bring together, and what a second row of the same name is called.

## Impact

- `server/src/workstreams/found/owners.ts`: whose something is, for the rules. What a plan answers is asked the same in a change of its own.
- `server/src/workstreams/found/rules.ts`: every join by a name asks for the owner first.
- Lists that were sorted before come apart at the next look. Nothing that the person changed themself is undone.
