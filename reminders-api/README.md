# DB Reminders API

The reminders app behind **DB Reminders** in DotBase: the same .NET web API (and MCP server)
as the original MEXT reminders starter, unchanged apart from this note.

DotBase copies these files to its data folder and starts the app there with `dotnet run`
(needs the .NET 10 SDK) on `http://127.0.0.1:5086`, with a Secret it makes for you. The
reminders are kept in `reminders.db` next to them. To use your own copy instead, set its
folder and Secret in DB Reminders → Settings.

Your iPhone reaches the same reminders through DotBase on the computer (same profile).
