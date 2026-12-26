# connector-vault Specification

## Purpose
How the sign-ins to outside tools are kept on this computer, so that no fault and no second process can lose them.

## Requirements

### Requirement: The connector master key is never replaced

The server SHALL treat the master key and the vault file as missing only when the file system says they do not exist, SHALL create the master key only where no file exists, and SHALL never write a key or vault over files it could not read.

#### Scenario: Data folder without its execute bit
- **WHEN** the connectors folder cannot be entered and a tracker read or sign-in save runs
- **THEN** no key or vault is written, the folder's permissions stay as they were, and after access is restored every saved sign-in reads back with the original key

#### Scenario: Key file unreadable
- **WHEN** the master key file exists but cannot be read
- **THEN** no new key is made and the vault is not written

#### Scenario: Vault present without its key
- **WHEN** the vault file exists and the master key file does not
- **THEN** no key is made and the vault keeps its sign-ins

#### Scenario: Two starts at once
- **WHEN** two starts each find no key and both try to make one
- **THEN** one key is kept, the other start uses it, and both starts' sign-ins are saved

#### Scenario: Two processes save at once
- **WHEN** one process saves a sign-in while another is between reading and writing the vault
- **THEN** it waits for the other and, if it cannot, fails without writing, and no saved sign-in is dropped

#### Scenario: Key file removed while running
- **WHEN** the key file is removed while the server runs and a sign-in is saved
- **THEN** the key is put back before the vault is written, and a different key in its place stops the save
