## ADDED Requirements

### Requirement: The Person's Own Words Count Most
What the person wrote about a workstream or a group SHALL count more for a plan than any title, name or place. Where a text names the group or the other workstream that something goes to, word for word and without denying it, an answer SHALL be able to put it there, although a title or the owner of its repository says otherwise. A text that says nothing of the kind SHALL leave titles right. No text SHALL put anything over the border of a group that is kept apart, or move a repository or project that the settings file names itself or whose group the person picked. What an answer did because of a text SHALL stand at every later look, after a restart and in later answers without another question, also when the text is gone, until an answer says otherwise.

#### Scenario: Two that are one
- **WHEN** a thread is called "Contoso / Shop", the person writes "The app and its shop, which Contoso pays for" about "Patient app" of Northwind, and the plan puts the two together
- **THEN** they are one workstream at every later look

#### Scenario: A repository that belongs elsewhere
- **WHEN** the person writes "The code for phones belongs here" about "Billing", and the plan puts the repository "px-mobile" there
- **THEN** "Billing" has the repository and its pull requests

#### Scenario: Words that deny it
- **WHEN** the person writes "This is not for Contoso" about "Billing", its thread is called "Northwind: Billing", and the plan puts it into "Contoso"
- **THEN** it stays in "Northwind"

#### Scenario: A client that is kept apart
- **WHEN** the person writes "One thing with the invoices" about something that they moved out of a group that is kept apart
- **THEN** no answer makes one workstream of the two

### Requirement: A New Text Is Read Soon
A text that is new, changed or deleted SHALL have the plan sort the list again without a press, at most once a minute. What the text is about MAY then get another name, another group and other parts. Of a group that is what goes there or leaves it. Everything else SHALL stand as it was. The same words again SHALL be nothing new. Dusk SHALL keep no word of a text that the person deleted, only a short sum of each text that a plan has read.

#### Scenario: One text
- **WHEN** the person writes about "Billing", and the plan would now call "Lisbon trip" "Journey" too
- **THEN** "Billing" can change, and "Lisbon trip" keeps its name

#### Scenario: A text in a hidden group
- **WHEN** the person writes about a group and hides it before a plan has read that
- **THEN** no plan is asked, and the text is read once they show the group again

### Requirement: What The Person Took Out Of The List Stays Out
The plan SHALL be told by name what the person took out of the list, as far as its group is not hidden: what is over, and what was no piece of work, with what had been put together there. An answer SHALL bring neither back, and SHALL give its name to nothing else in its group. What is over SHALL keep its open tasks and pull requests, and the question SHALL count them with no other workstream.

#### Scenario: It was no piece of work
- **WHEN** the person dismissed "Office files" as wrong, and the plan puts the threads "Reports" and "Exports" together again
- **THEN** there is no such workstream, and the two threads stand under their group

#### Scenario: A name that is over
- **WHEN** the person dismissed "Office files" as out of date, and the plan calls "Garden shed" of the same group "Office files"
- **THEN** "Garden shed" keeps its name

#### Scenario: Another one has tasks of the same project
- **WHEN** "Winter sale" has all of a project, and one task of it is in "Print the labels", which the person dismissed as out of date
- **THEN** the question counts that task not with "Winter sale", as the page does

## RENAMED Requirements

- FROM: `### Requirement: Only Names Go To The Plan`
- TO: `### Requirement: Only Names And The Person's Own Words Go To The Plan`

## MODIFIED Requirements

### Requirement: Only Names And The Person's Own Words Go To The Plan
The question SHALL hold only titles of threads, tasks and pull requests, names of groups, workstreams, projects and repositories, whose each project and repository is, what the person wrote about a workstream or a group, and numbers of what is open. Each repository SHALL have its account before its name, and each project its tracker behind it, with the account that works on its tasks. When nobody knows that account, the team or the initiative that the project is in SHALL stand there, in words that do not call it the owner. The question SHALL say that the same name at two owners means two things, also inside an entry of the first guess, SHALL name what of another owner a thread, a branch or a pull request works for together with an entry, and SHALL mark the entries that came together like that before. It SHALL NOT hold a message, a link, an email address, a sign-in name, a folder, or an ID that a tool or Dusk uses. The person's own account SHALL stay out, since that is a sign-in name, and at each host where nobody knows which account that is, every account SHALL be a number. In a title or a text of the person's, the owner before a repository SHALL stay out as well. Titles of agents' threads SHALL go along only for a row that has no other title. A text of the person's SHALL go out with its lines and be cleaned like a title, and a link in it to one of their repositories SHALL be that name. All their texts together SHALL take at most three tenths of the question, and when they are longer, each of the long ones SHALL be cut and the short ones SHALL go whole. Nothing of a group that the person hid SHALL go out, neither under a name that a plan gave it since, nor in a row of another group whose agents worked there, nor in a group of the same name that new titles make, nor as the owner of something else, also when its account is called otherwise. The question SHALL stay under a ceiling, and what tells least about the work SHALL be left out first. What was left out SHALL stay as the rules have it.

#### Scenario: A title with an address in it
- **WHEN** a thread is called "Ask dana@northwind.example about https://northwind.example/x"
- **THEN** neither the address nor the link is in the question

#### Scenario: Thousands of threads
- **WHEN** the person has 5,600 threads, 1,100 tasks and 380 pull requests
- **THEN** the question stays under the ceiling, and every row is in it

#### Scenario: A text with a link in it
- **WHEN** the person writes "The code is in https://github.com/northwind/px-mobile, ask dana@northwind.example"
- **THEN** the question says "The code is in px-mobile, ask", without the address

### Requirement: What Stood Keeps Standing
The next look SHALL lay the last answer of a plan over the rules' list before any plan is asked, and what is new SHALL stand where the rules have it. That list SHALL hold when no plan can answer, however many looks go by without one. The question SHALL say which rows stood like that before. A row that stood in the last list and is still most of what it is made of SHALL keep its name and its group, whatever the plan says now, until the person writes something else about it, about its group or about the one that it would go to. No other row SHALL get that name. No limit that holds for a single answer SHALL take apart what several of them made, and a group of the last list SHALL stay when one row is left in it. New work in a place that an old row had SHALL stand as the rules have it, unless it has a name of that row. Where the person has since named another group in a title or filed the thread there, the rules SHALL hold and not the last answer.

#### Scenario: A second look
- **WHEN** the plan sorted the work before, nothing changed in "Patient app", and the plan now calls it "Clinic app"
- **THEN** the row is still called "Patient app"

#### Scenario: A look without a plan
- **WHEN** the plan put two rows together at the last look, and it has no room at this one
- **THEN** the two are still one row, and the list says that the plan had no room

#### Scenario: New work in an old place
- **WHEN** the plan called the only thread of a repository "Dentist", and by the next look that thread is gone and a new one there is called "Price list"
- **THEN** the list has a row "Price list" where the rules put it, and no row "Dentist"

### Requirement: Borders And The Person's Changes Hold
Groups of the settings file SHALL keep their IDs and names. A repository or project that the settings file names itself, or whose group the person picked, SHALL stay in that group, also when a loose thread of it goes to another one. When the file only names the owner of a repository or the team over a project, that SHALL be a first guess, and an answer can move it. A row whose own thread names a client SHALL NOT go to another client, also after an answer moved the row or gave the client's group another name, and two clients SHALL NOT share a row, unless the person wrote that it belongs there. What lies loose with one client SHALL NOT go along to another. Of an entry that names whole rows and single things of other rows, the rows SHALL say whose it is. Nothing SHALL move into or out of a group that is marked as isolated. A name, a group or a merge of the person's SHALL go along as settled, no answer SHALL change it, and two rows that the person changed or wrote about SHALL NOT become one.

#### Scenario: A repository that the settings file names
- **WHEN** the settings file names the repository "northwind/ledger" for one client, and the plan puts it into a workstream of another client
- **THEN** the repository stays with its client

#### Scenario: A company's own repositories
- **WHEN** the settings file only names the owner "northwind" for a group, and the plan moves one of its repositories to a client it is for
- **THEN** the repository goes there

#### Scenario: A name of the person's
- **WHEN** the person called a row "Booking" and the plan calls it "Appointments"
- **THEN** it stays "Booking"

### Requirement: A Plan Is Asked By Itself, And Only When Something Is New
As soon as the person has let a plan sort their work and that work is found, the plan SHALL get its first question without a press. After an answer it SHALL be asked again by itself only when there is a thread or a project that no plan has placed and that the rules did not put into a row of the last answer, or when the person has written, changed or deleted a text about a workstream or a group since. At least an hour SHALL lie between two questions that nobody asked for, or a minute when at least five things and a fifth of the list are new, or a text is. A press SHALL ask at once, and SHALL stop a question that is out. When the person tidies only by hand, only a press SHALL ask. To let a plan sort, or another one, SHALL count as a press. To pick another model of the plan SHALL count as one while the person waits for an answer, and SHALL leave a question alone that is out. A plan that has sorted the list SHALL get no question only because tidying was off and is on again, and what became of the questions to another plan SHALL not hold it back. When the person takes back that a plan may sort, the question that is out SHALL stop and its answer SHALL change nothing. No look and no page SHALL wait for an answer.

Nothing SHALL be asked about an empty list or about a hidden group, also when the person hides that group while the question is made or before it goes out a second time. Once they show it, what is in it SHALL count as new, also when a thread there was closed since or another one came. What a question has no room for SHALL count as new too, and SHALL come first in the next one.

An answer SHALL put nothing into a hidden group, also when nothing is in that group now, and SHALL give its name to no other one. What a title puts into a hidden group SHALL stay there, also when a plan called another group so before.

#### Scenario: The person agrees
- **WHEN** the person lets their plan sort their work
- **THEN** the list of the rules is there at once, the page says that the plan sorts it, and the list changes when the plan has answered

#### Scenario: Nothing is new
- **WHEN** a day goes by in which the person only writes in threads that are in the list
- **THEN** no plan is asked

#### Scenario: A tool is connected after the first answer
- **WHEN** the plan has just sorted the threads and the person connects Linear with twelve projects
- **THEN** the plan is asked again a minute after the first question

#### Scenario: Tidying is turned off and on again
- **WHEN** the plan has sorted the list, nothing is new, and the person turns tidying off and on again
- **THEN** no plan is asked

#### Scenario: Another plan is picked
- **WHEN** Claude has sorted the list and the person lets their ChatGPT plan sort it from now on
- **THEN** that plan is asked at once, also when they tidy only by hand

#### Scenario: The model is gone
- **WHEN** the page says that the plan no longer offers the picked model, and the person picks another one
- **THEN** the plan is asked at once

#### Scenario: A plan uses the name of a hidden group
- **WHEN** the person hid "Fabrikam", all of its threads are closed since, and the plan answers with a new group "Fabrikam" for the shop
- **THEN** the shop stays in the group that it was in, and the person still sees it

#### Scenario: More than one question holds
- **WHEN** the list has 200 rows and a question has room for 150
- **THEN** the other 50 are in the next question, and after its answer nothing counts as not sorted

#### Scenario: A hidden group is shown again
- **WHEN** the person hid the group "Personal" before the plan was asked and shows it now
- **THEN** the page counts what is in it as not sorted yet, and the next question has it

#### Scenario: Words while a question is out
- **WHEN** the person writes about "Lisbon trip" while the plan reads what they wrote about "Billing"
- **THEN** that question goes on, and the next one goes out for "Lisbon trip" a minute after it at the earliest

#### Scenario: Words of somebody who tidies by hand
- **WHEN** the person tidies only by hand and writes about "Billing"
- **THEN** no plan is asked until they press

### Requirement: The Person's Changes Lie Over The Plan's Answer
What a plan said last SHALL lie over what the rules found, and what the person changed SHALL lie over that. What is kept of an answer SHALL have nothing in it that only the person said, so that taking a change back gives the list that the plan and the rules make without it, also after another answer. A change of one workstream SHALL leave every other one as it was, also when a plan had made the two of one. A workstream that the person changed SHALL be the one that has most of it, whatever a later look or a plan makes of the rest. One that they moved SHALL take no larger workstream along out of another group: then both SHALL stand. A plan SHALL be able to make one workstream of one that they moved and another there, and that SHALL stay so when they take the move back. It SHALL NOT do so where only their move has the moved one with another client than a title or a border says. What they wrote about one of the two SHALL go before the title, and never before the border. A thread that names a workstream by any name that it had SHALL stay there when the person gives its repository to another one.

#### Scenario: The plan made two of one
- **WHEN** a plan made "Billing" and "Reports" of one workstream, and the person pins "Billing"
- **THEN** "Billing" is pinned, and "Reports" has the name, the group, the threads and the repository that it had

#### Scenario: Taken back after another answer
- **WHEN** the person puts "Taxes" into "Northwind", a plan then sorts the list again, and the person takes the change back
- **THEN** "Taxes" is in the group where it was found, with all that was in it

#### Scenario: A plan puts something to it
- **WHEN** the person put two workstreams together, and a plan puts a third one to them
- **THEN** all three are one, and when the person takes them apart again, the third one is where the plan put it

#### Scenario: A plan makes one of a moved one and another
- **WHEN** the person puts "Taxes" into "Northwind", and a plan makes one workstream of it and "Billing" there
- **THEN** the two are one at every later look, and "Billing" is still in "Northwind" when the person takes the change back

#### Scenario: Its thread gets the title of a larger one
- **WHEN** the person moves "Audit" from "Northwind" to "Contoso", and its only thread is then called "Northwind: Reports"
- **THEN** "Audit" stands in "Contoso" with that thread, and "Reports" is in "Northwind" with all that it had

#### Scenario: A plan puts a thread of the other group into a moved one
- **WHEN** the person puts "Taxes" into "Northwind", a plan puts the thread "Northwind: Exports" into it, and the person takes the change back
- **THEN** that thread is still in "Northwind"

#### Scenario: Another client's work
- **WHEN** the person puts "Shop" into "Northwind", its thread is called "Contoso / Shop", and a plan makes one workstream of it and "Billing" there
- **THEN** both stand in "Northwind" as they were, and a thread of "Northwind" does not go into "Shop" either

#### Scenario: Words that join a moved one with another
- **WHEN** the person puts "Shop" into "Northwind", writes "It pays for the billing" about it, and a plan makes one workstream of it and "Billing" there
- **THEN** the two are one at every later look, also when the person takes the move back

#### Scenario: A repository goes, and the thread that names the workstream stays
- **WHEN** a plan calls "Patient app" "Bookings", and the person gives its repository to "Billing"
- **THEN** the thread "Northwind: Patient app" is still in "Bookings"
