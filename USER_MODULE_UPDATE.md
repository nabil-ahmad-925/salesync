# Users Module - Work Update

## Status

The Users backend module is implemented and its focused test suite passes. The existing module was reviewed and verified; no new user business logic was added during this review.

## API operations

All routes are under `/api/v1` and are connected to the Users Lambda:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/me` | Return the signed-in user, role, and permissions |
| GET | `/users` | List users |
| POST | `/users` | Invite a user and assign a role |
| PATCH | `/users/{id}` | Update profile fields or active status |
| PUT | `/users/{id}/role` | Change a user’s role |
| GET | `/roles` | List roles |
| POST | `/roles` | Create a custom role |
| GET | `/roles/{id}` | Get one role |
| PATCH | `/roles/{id}` | Update a role |
| DELETE | `/roles/{id}` | Delete an eligible custom role |

## Flow and rules

- API Gateway authorizes requests using Cognito. The authorizer looks up the user and rejects missing or inactive users.
- The Users handler checks role permissions for each operation.
- Users are stored in the `users` table; roles are stored in the `settings` table.
- Inviting a user creates the Cognito account first, then stores the user in DynamoDB. If the database write fails, the handler attempts to remove the Cognito account.
- User updates can enable or disable the Cognito account. The last active admin cannot be deactivated or demoted.
- System roles cannot be renamed or deleted. The admin role must retain its management permissions, and a role held by a user cannot be deleted.

## Verification

- `npm.cmd test -- users-roles.test.ts`: passed, 6 tests.
- The tests use DynamoDB Local and mock Cognito; they do not call AWS.
- Lambda typecheck currently reports an unrelated error in `src/handlers/projects/index.ts`: `Cannot find name 'tables'`.
- A Postman collection is available at `postman/salesync-users-roles.postman_collection.json`. It has 10 requests. Postman requires a running API Gateway; this repository does not currently configure a local API server.

## UI

There is no dedicated Users or Roles management screen in the frontend. User identity and the users directory are used by other screens. Role management is currently performed through the API.
