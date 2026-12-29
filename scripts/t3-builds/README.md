# A ready build for every version of T3 Code

T3's desktop app takes an interface that somebody else built, and it has to be made for exactly the version that runs. T3 brings out up to four versions a day. The workflow `t3 builds` looks which of them lack an interface with Dusk in it, and starts a run of `t3 build` for each. That run makes it for this one version, tries it in T3's real app and puts it into one release of this repository, so that nobody has to build anything.

```sh
gh variable set T3_BUILDS --body on                          # switch it on: from now on it runs and publishes by itself
gh variable set T3_BUILDS --body off                         # switch it off. What is published stays
gh workflow run t3-builds.yml                                # look now
gh workflow run t3-builds.yml -f versions=0.1.18             # build this one again, also one that was given up
gh workflow run t3-builds.yml -f versions="stable:3 nightly:10" --ref <branch>   # try a branch. It publishes nothing
```

GitHub stops a workflow that runs by the clock when nobody pushed to the repository for 60 days. `gh workflow enable t3-builds.yml` starts it again.

## What the runs do

| Step | What | Rights |
|---|---|---|
| look, in `t3 builds` | Which versions have no build, or one from before the last change to what we add. Stable ones from 0.1.16 on and the 20 newest nightlies, the newest first. It starts a run for each, never a second one for the same version, and no more once six are under way. It also sees whether a run broke off while it wrote the lists, and starts one that mends them. With nothing to do it ends in seconds. A look comes with every push to `main`. GitHub's clock should start one every half hour too, but it can be hours late or leave some out. | reads, starts runs |
| build, in `t3 build` | T3's source at the tag, our pieces, T3's own build, and the archive | none |
| try | T3's real app of that version starts twice, first as it comes and then with the archive. The entry is there, a made-up page answers in it, a thread opens, the window reports no error that T3 alone does not, and the number of requests shows. After that, stable versions also on a Mac, when GitHub has one. When it has none, the page of the run says so and the build is published all the same, unless that version had failed on a Mac before. | none |
| gather | Both lists as they would be, and an installation with the public directory's own tool | reads |
| publish | Asks T3's repository which commit the version is, checks names, sizes and checksums again, then uploads the archive, and after it the lists. Only on `main`, and only while `T3_BUILDS` is `on`. | writes |

At most four versions are built at once. Each run stands in one of four lines, and GitHub lets one of a line go at a time.

Building and trying run other people's code: T3's, and that of a thousand packages. Those machines have no right and no secret. But GitHub gives every machine a token for the files and the caches of its run, and code on it can get at that. So a run makes one version and takes no file of another run: a version can spoil or fake its own build and its own try, and never those of another. No workflow of this repository takes anything out of a cache, which a test checks. The last step runs nothing out of an archive.

A failure does not make a run red. Only a step that got no machine does, since GitHub cancels it, and that needs nobody. `gh run view` shows the page of the run, and pictures of T3's window lie with its files.

## What is published

The release has the tag `t3-interface`. It is marked as a trial, so GitHub never calls it the latest.

- `dusk-for-t3-<version>-<n>.tar.gz`: the interface, with `index.html` at its root. An archive never changes under its name: a new one for the same version has the next number.
- `builds.json`: `builds` names each archive with its checksum. `unfit` has the versions without a build, each with one line that says why. `tried` counts what went wrong, for the workflow itself.
- `dusk.json`: the description for the public directory.

T3's device view has 3D models of iPhones and an iPad, which Apple made. T3's list of their sources says that no license to hand them on has been established. So no build has them, also not one that a person makes on their own computer: `scripts/lib/inside-t3-models.mjs` takes them out, and an archive with a model in it is refused. T3 shows those devices as it shows every other one, flat or in the plain shape that it draws itself.

An archive goes for one of two reasons, each time the lists change:

- The list names a newer one for the same version, made more than an hour ago.
- It is a nightly that is no longer among the newest 20. That goes at once, and never while T3's versions could not be read.

A file that a person put there is never deleted. When one stands where a list belongs, it gets another name.

The list heals by itself. An entry in `builds.json` counts only when it is whole and the release holds the archive that it names, with its size and checksum. Any other is as if it were not there, and a list that is gone or broken is an empty one. The next looks build what is missing, under new numbers, and the old archives stay until their replacements have been there for an hour. When GitHub does not answer, the run ends and changes nothing, and the next look goes on.

A version where the entry has no place is given up at once, any other failure after the third time, with at least half an hour between the tries. From then on it gets one more try a day, since GitHub or npm can have been at fault. When GitHub has no machine to build it or to try it on Linux, the version counts as if there had been no run, and the next look starts it again. One issue names those that were given up, also before anything was ever published. It is the same one each time, and it closes when none is left. Both are tried again when what we add changes, or on request.

## The public directory

[t3extensions.com](https://t3extensions.com) lists interfaces for T3. Its tool can install from the address of `dusk.json` without a listing:

```sh
npx t3extensions@latest install https://github.com/sami-abdul/dusk/releases/download/t3-interface/dusk.json
```

`directory/sami-abdul.json` is the file for its `registry/namespaces/` folder, which makes the name `@sami-abdul/dusk` work. It goes there in a pull request that the owner of this repository opens. No script here sends it.

`pictures.mjs` makes the pictures of the listing in T3's real app, from made-up threads.
