# A ready build for every version of T3 Code

T3's desktop app takes an interface that somebody else built, and it has to be made for exactly the version that runs. T3 brings out up to four versions a day. The workflow `t3 builds` makes the interface with Dusk in it for each of them, tries it in T3's real app and puts it into one release of this repository, so that nobody has to build anything.

```sh
gh variable set T3_BUILDS --body on                          # switch it on: from now on it runs and publishes by itself
gh variable set T3_BUILDS --body off                         # switch it off. What is published stays
gh workflow run t3-builds.yml                                # look now
gh workflow run t3-builds.yml -f versions=0.1.18             # build this one again, also one that was given up
gh workflow run t3-builds.yml -f versions="stable:3 nightly:10" --ref <branch>   # try a branch. It publishes nothing
```

GitHub stops a workflow that runs by the clock when nobody pushed to the repository for 60 days. `gh workflow enable t3-builds.yml` starts it again.

## What a run does

| Step | What | Rights |
|---|---|---|
| look | Which versions have no build, or one from before the last change to what we add. Stable ones from 0.1.16 on and the 20 newest nightlies, at most six a run, the newest first. It also sees whether a run broke off while it wrote the lists, which the last step then mends. With nothing to do the run ends here, in seconds. | reads |
| build | T3's source at the tag, our pieces, T3's own build, and the archive | none |
| try | T3's real app of that version starts twice, first as it comes and then with the archive. The entry is there, a made-up page answers in it, a thread opens, the window reports no error that T3 alone does not, and the number of requests shows. Stable versions also on a Mac. | none |
| gather | Both lists as they would be, and an installation with the public directory's own tool | reads |
| publish | Checks names, sizes and checksums again, then uploads the archives, and after them the lists. Only on `main`, and only while `T3_BUILDS` is `on`. | writes |

Building and trying run other people's code: T3's, and that of a thousand packages. So those machines can change nothing, keep no cache, and what they say about themselves is not believed. The last step runs nothing out of an archive.

A failure does not make a run red. `gh run view` shows the page of the run with every version, and pictures of T3's window lie with its files.

## What is published

The release has the tag `t3-interface`. It is marked as a trial, so GitHub never calls it the latest.

- `dusk-for-t3-<version>-<n>.tar.gz`: the interface, with `index.html` at its root. An archive never changes under its name: a new one for the same version has the next number.
- `builds.json`: `builds` names each archive with its checksum. `unfit` has the versions without a build, each with one line that says why. `tried` counts what went wrong, for the workflow itself.
- `dusk.json`: the description for the public directory.

Stable versions stay. Nightlies beyond the newest 20 go, and so does an archive that was replaced, one change of the list later. Files that the workflow did not make are left alone.

A version where the entry has no place is given up at once, any other failure after the third time. When it was a machine that gave no answer, it is tried again six hours later. One issue names them. It is the same one each time, and it closes when none is left. A given-up version is tried again when what we add changes, or on request.

## The public directory

[t3extensions.com](https://t3extensions.com) lists interfaces for T3. Its tool can install from the address of `dusk.json` without a listing:

```sh
npx t3extensions@latest install https://github.com/sami-abdul/dusk/releases/download/t3-interface/dusk.json
```

`directory/sami-abdul.json` is the file for its `registry/namespaces/` folder, which makes the name `@sami-abdul/dusk` work. It goes there in a pull request that the owner of this repository opens. No script here sends it.

`pictures.mjs` makes the pictures of the listing in T3's real app, from made-up threads.
