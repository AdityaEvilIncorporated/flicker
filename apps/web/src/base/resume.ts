/** Where to go on, and with what, once the PIN that a locked kitchen screen asked for is right. */
export interface Resume {
  readonly dockId: string;
  readonly href: string;
  readonly wish: unknown;
}

let waiting: Resume | undefined;

export const setResume = (resume: Resume | undefined): void => void (waiting = resume);
export const peekResume = () => waiting;
