import { createContext, useContext } from "react";
import { EMPTY_USER_DIRECTORY, type UserDirectory } from "./utils";

// Provided by WorkshopPage, so the tabs and the number history can show
// user emails without passing the directory through every component.
export const UserDirectoryContext = createContext<UserDirectory>(EMPTY_USER_DIRECTORY);

export function useUserDirectory(): UserDirectory {
  return useContext(UserDirectoryContext);
}
