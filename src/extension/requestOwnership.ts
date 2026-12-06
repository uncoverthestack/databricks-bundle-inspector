/** A completion may publish only while it still owns its request. No VS Code dependency. */
export interface RequestCheck {
  isCurrent(): boolean;
}

export interface OwnedRequest extends RequestCheck {
  /** Stop publication, without interrupting work or cancelling a newer request. */
  cancel(): void;
}

/** Owns one stream of requests, such as navigation in the graph panel. */
export class RequestOwner {
  private current = {};

  begin(): OwnedRequest {
    this.invalidate();
    const check = this.capture();
    return {
      ...check,
      cancel: () => {
        if (check.isCurrent()) this.invalidate();
      },
    };
  }

  /** Follow the existing request without superseding it (for example a save refresh). */
  capture(): RequestCheck {
    const current = this.current;
    return { isCurrent: () => this.current === current };
  }

  invalidate(): void {
    this.current = {};
  }
}

/** Diagnostic checks compete within a bundle, independently of checks for other bundles. */
export class BundleRequestOwners {
  private readonly owners = new Map<string, RequestOwner>();

  begin(bundleRoot: string): RequestCheck {
    let owner = this.owners.get(bundleRoot);
    if (!owner) {
      owner = new RequestOwner();
      this.owners.set(bundleRoot, owner);
    }
    return owner.begin();
  }

  forget(bundleRoot: string): void {
    this.owners.get(bundleRoot)?.invalidate();
    this.owners.delete(bundleRoot);
  }
}
