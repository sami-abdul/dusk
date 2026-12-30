## ADDED Requirements

### Requirement: The last line of Health shows the computer's resources
On macOS and Linux, Health SHALL keep one text summary for the computer that runs Dusk. It SHALL show how many processors were busy on average since the previous reading, rounded to the nearest whole processor, then memory in use and the space available to write on the disk holding Dusk's data. Only memory SHALL affect the state, advice or alert. A change in the readings alone SHALL NOT create another card or notification.

#### Scenario: All readings are available
- **WHEN** 32 processors spent 43.75 percent of their time working and the disk has 1,240 billion bytes available
- **THEN** the line reads "Dusk runs on Studio. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free." for Studio with 140 of 512 GB in use

#### Scenario: First reading or missing numbers
- **WHEN** the server starts
- **THEN** Health returns without waiting for a second processor reading and the server takes it after one second
- **AND** Health omits processors without a valid interval of at least a second, and disk space if the disk reports no blocks or fails to answer within two seconds

#### Scenario: Disk sizes
- **WHEN** the disk has 9.6 or 10,000 billion bytes available
- **THEN** the line says "9.6 GB of disk free." or "10,000 GB of disk free." with one decimal below 10 GB and whole GB otherwise

#### Scenario: A disk keeps processors waiting
- **WHEN** four processors spend 1.2 seconds working, 2.5 waiting for disk and 0.3 idle in one second on Linux
- **THEN** Health shows one busy processor and counts free space in the units the file system uses for available blocks
